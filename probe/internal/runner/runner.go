// Package runner drives probe cycles on a ticker.
package runner

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"sync"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
	"github.com/usespotlightai/qa-tidepool/probe/internal/report"
)

// shutdownFlushTimeout bounds the best-effort flush made when a cycle is
// interrupted by shutdown.
const shutdownFlushTimeout = 3 * time.Second

// Runner checks all probes each cycle and reports the results.
type Runner struct {
	Cfg      *config.Config
	Checker  *check.Checker
	Reporter *report.Reporter
	// NewTicker returns a tick channel and its stop function; injectable.
	NewTicker func(d time.Duration) (<-chan time.Time, func())
	Log       *slog.Logger
	// Out receives each result as one JSON object per line (NDJSON); nil disables.
	Out io.Writer

	outMu sync.Mutex
}

// emit writes results to Out, one compact JSON line each, in order. A write
// failure is logged and never affects reporting.
func (r *Runner) emit(results []check.Result) {
	if r.Out == nil {
		return
	}
	r.outMu.Lock()
	defer r.outMu.Unlock()
	for _, res := range results {
		b, err := json.Marshal(res)
		if err == nil {
			_, err = r.Out.Write(append(b, '\n'))
		}
		if err != nil {
			r.Log.Warn("json output write failed", "err", err)
			return
		}
	}
}

// RealTicker is the production NewTicker.
func RealTicker(d time.Duration) (<-chan time.Time, func()) {
	t := time.NewTicker(d)
	return t.C, t.Stop
}

// Cycle checks every probe concurrently, then flushes the buffer. It returns
// the flush error, if any.
func (r *Runner) Cycle(ctx context.Context) error {
	probes := r.Cfg.Probes
	results := make([]check.Result, len(probes))
	var wg sync.WaitGroup
	for i, p := range probes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i] = r.Checker.CheckWithRetry(ctx, p)
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		// Shutdown: keep what finished before the cancel (probes cut short by
		// it only report "canceled", which says nothing about the endpoint)
		// and make one best-effort flush on a fresh deadline.
		done := results[:0:0]
		for _, res := range results {
			if res.Error != nil && *res.Error == "canceled" {
				continue
			}
			done = append(done, res)
		}
		r.emit(done)
		r.Reporter.Add(done)
		fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownFlushTimeout)
		defer cancel()
		if err := r.Reporter.Flush(fctx); err != nil {
			r.Log.Warn("shutdown flush failed", "buffered", r.Reporter.Buffered(), "err", err)
		}
		return ctx.Err()
	}
	up, recovered := 0, 0
	for _, res := range results {
		if res.OK {
			up++
			if res.Attempts > 1 {
				recovered++
			}
		}
	}
	r.emit(results)
	r.Reporter.Add(results)
	r.Log.Info("probe cycle", "probes", len(results), "up", up, "down", len(results)-up, "recovered", recovered, "buffered", r.Reporter.Buffered())
	return r.Reporter.Flush(ctx)
}

// Run does one cycle immediately and then one per tick until ctx is done.
func (r *Runner) Run(ctx context.Context) {
	ticks, stop := r.NewTicker(time.Duration(r.Cfg.IntervalSeconds) * time.Second)
	defer stop()
	_ = r.Cycle(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticks:
			if ctx.Err() != nil {
				return
			}
			_ = r.Cycle(ctx)
		}
	}
}
