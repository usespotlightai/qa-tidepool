// Package runner drives probe cycles on a ticker.
package runner

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"reflect"
	"sort"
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
	// Now is the clock for scheduling; nil means time.Now.
	Now func() time.Time
	// Load re-reads the config on reload; nil disables reload.
	Load func() (*config.Config, error)
	// Out receives each result as one JSON object per line (NDJSON); nil disables.
	Out io.Writer
	// Concurrency caps the checks running in parallel per cycle; <= 0 means
	// no limit.
	Concurrency int
	// LastDown is the number of probes down in the most recent cycle; set by cycleProbes.
	LastDown int
	// DryRun logs results instead of buffering and reporting them to the API.
	DryRun bool

	outMu sync.Mutex
	// lat is the last hour of latencies per probe; touched only by the run loop.
	lat latencies
	// state maps probe name to last-known OK state; touched only by the run loop.
	state map[string]bool
	// downSince maps a down probe to when its probe.down was logged; touched only by the run loop.
	downSince map[string]time.Time
}

// emitLine wraps a Result with the attempts count for JSON output.
type emitLine struct {
	check.Result
	Attempts int `json:"attempts"`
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
		b, err := json.Marshal(emitLine{res, res.Attempts})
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
	return r.cycleProbes(ctx, r.enabled(r.Cfg.Probes))
}

// enabled returns the probes that are not disabled.
func (r *Runner) enabled(probes []config.Probe) []config.Probe {
	var out []config.Probe
	for _, p := range probes {
		if p.IsEnabled() {
			out = append(out, p)
		}
	}
	return out
}

// logTransitions logs when a probe's state flips between up and down.
func (r *Runner) logTransitions(results []check.Result) {
	if r.state == nil {
		r.state = make(map[string]bool)
	}
	if r.downSince == nil {
		r.downSince = make(map[string]time.Time)
	}
	now := r.now()
	for _, res := range results {
		prev, seen := r.state[res.Probe]
		r.state[res.Probe] = res.OK
		if !seen {
			if !res.OK {
				attrs := []any{"probe", res.Probe, "service_id", res.ServiceID, "url", res.URL}
				if res.StatusCode != nil {
					attrs = append(attrs, "status_code", *res.StatusCode)
				}
				if res.Error != nil {
					attrs = append(attrs, "err", *res.Error)
					if res.ErrorDetail != "" {
						attrs = append(attrs, "err_detail", res.ErrorDetail)
					}
				}
				r.downSince[res.Probe] = now
				r.Log.Warn("probe.down", attrs...)
			}
		} else if prev && !res.OK {
			attrs := []any{"probe", res.Probe, "service_id", res.ServiceID, "url", res.URL}
			if res.StatusCode != nil {
				attrs = append(attrs, "status_code", *res.StatusCode)
			}
			if res.Error != nil {
				attrs = append(attrs, "err", *res.Error)
				if res.ErrorDetail != "" {
					attrs = append(attrs, "err_detail", res.ErrorDetail)
				}
			}
			r.downSince[res.Probe] = now
			r.Log.Warn("probe.down", attrs...)
		} else if !prev && res.OK {
			attrs := []any{"probe", res.Probe, "service_id", res.ServiceID, "url", res.URL}
			if res.StatusCode != nil {
				attrs = append(attrs, "status_code", *res.StatusCode)
			}
			if since, ok := r.downSince[res.Probe]; ok {
				attrs = append(attrs, "down_for", now.Sub(since).Round(time.Second).String())
				delete(r.downSince, res.Probe)
			}
			r.Log.Info("probe.up", attrs...)
		}
	}
}

func (r *Runner) cycleProbes(ctx context.Context, probes []config.Probe) error {
	results := make([]check.Result, len(probes))
	start := time.Now()
	var sem chan struct{}
	if r.Concurrency > 0 {
		sem = make(chan struct{}, r.Concurrency)
	}
	var wg sync.WaitGroup
	for i, p := range probes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if sem != nil {
				select {
				case sem <- struct{}{}:
					defer func() { <-sem }()
				case <-ctx.Done():
					// CheckWithRetry returns "canceled" at once; recordLatencies drops it.
				}
			}
			results[i] = r.Checker.CheckWithRetry(ctx, p)
		}()
	}
	wg.Wait()
	r.warnSlow(probes, results)
	results = r.recordLatencies(results)
	if ctx.Err() != nil {
		// Shutdown: keep what finished before the cancel (probes cut short by
		// it only report "canceled", which says nothing about the endpoint)
		// and make one best-effort flush on a fresh deadline.
		r.emit(results)
		if r.DryRun {
			r.logDryRun(results)
			return ctx.Err()
		}
		r.Reporter.Add(results)
		fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownFlushTimeout)
		defer cancel()
		if err := r.Reporter.Flush(fctx); err != nil {
			r.Log.Warn("shutdown flush failed", "buffered", r.Reporter.Buffered(), "err", err)
		}
		return ctx.Err()
	}
	r.logTransitions(results)
	up, recovered := 0, 0
	for _, res := range results {
		if res.OK {
			up++
			if res.Attempts > 1 {
				recovered++
			}
		}
	}
	r.LastDown = len(results) - up
	r.emit(results)
	if r.DryRun {
		r.logDryRun(results)
		r.Log.Info("probe cycle", "probes", len(results), "up", up, "down", len(results)-up, "recovered", recovered, "buffered", 0, "window_samples", r.lat.total(), "concurrency", r.Concurrency, "duration", time.Since(start), "dry_run", true)
		return nil
	}
	r.Reporter.Add(results)
	r.Log.Info("probe cycle", "probes", len(results), "up", up, "down", len(results)-up, "recovered", recovered, "buffered", r.Reporter.Buffered(), "window_samples", r.lat.total(), "concurrency", r.Concurrency, "duration", time.Since(start))
	return r.Reporter.Flush(ctx)
}

// warnSlow logs probe.slow for each passing check whose latency passed 80% of
// its timeout. It only reads, and must run before recordLatencies, which
// filters results so they no longer line up with probes.
func (r *Runner) warnSlow(probes []config.Probe, results []check.Result) {
	for i, res := range results {
		p := probes[i]
		if res.OK && res.LatencyMS > p.TimeoutSeconds*800 {
			r.Log.Warn("probe.slow", "probe", p.Name, "latency_ms", res.LatencyMS, "timeout_seconds", p.TimeoutSeconds)
		}
	}
}

// logDryRun logs each result as not reported.
func (r *Runner) logDryRun(results []check.Result) {
	for _, res := range results {
		attrs := []any{"probe", res.Probe, "service_id", res.ServiceID, "ok", res.OK, "latency_ms", res.LatencyMS}
		if res.StatusCode != nil {
			attrs = append(attrs, "status_code", *res.StatusCode)
		}
		if res.Error != nil {
			attrs = append(attrs, "err", *res.Error)
		}
		r.Log.Info("probe.result", append(attrs, "reported", false)...)
	}
}

// recordLatencies adds each result's latency to its probe's window and sets
// P95MS. Results cut short by shutdown ("canceled") say nothing about the
// endpoint, so they are dropped; failures and timeouts count as samples.
func (r *Runner) recordLatencies(results []check.Result) []check.Result {
	now := r.now()
	kept := results[:0:0]
	for _, res := range results {
		if res.Error != nil && *res.Error == "canceled" {
			continue
		}
		r.lat.add(res.Probe, now, res.LatencyMS)
		if v, ok := r.lat.p95(res.Probe, now); ok {
			res.P95MS = &v
		}
		kept = append(kept, res)
	}
	return kept
}

func (r *Runner) now() time.Time {
	if r.Now != nil {
		return r.Now()
	}
	return time.Now()
}

// due returns the probes whose interval has elapsed since they last ran, and
// marks them as run now. Ticks arrive with scheduler jitter, so a probe is due
// once within half a tick of its interval; an exact comparison would skip a
// probe whose tick woke slightly early and run it at twice its interval.
func (r *Runner) due(last map[string]time.Time) []config.Probe {
	now := r.now()
	slack := time.Duration(r.Cfg.TickSeconds()) * time.Second / 2
	var out []config.Probe
	for _, p := range r.Cfg.Probes {
		if !p.IsEnabled() {
			continue
		}
		t, ok := last[p.Name]
		if !ok || now.Sub(t) >= time.Duration(r.Cfg.EffectiveInterval(p))*time.Second-slack {
			out = append(out, p)
			last[p.Name] = now
		}
	}
	return out
}

// warnStaleIntervals logs one warning per probe whose effective interval is
// longer than the API's freshness window: the API ignores its results by the
// time the next one arrives, so the probe never marks its service degraded.
func (r *Runner) warnStaleIntervals() {
	WarnStaleIntervals(r.Cfg, r.Log)
}

// WarnStaleIntervals is warnStaleIntervals for a config and logger without a Runner.
func WarnStaleIntervals(cfg *config.Config, log *slog.Logger) {
	for _, p := range cfg.Probes {
		if eff := cfg.EffectiveInterval(p); eff > config.APIFreshnessSeconds {
			log.Warn("probe interval exceeds API freshness window; its service will never be marked degraded", "probe", p.Name, "interval_seconds", eff, "max_fresh_seconds", config.APIFreshnessSeconds)
		}
	}
}

// reload loads a new config and swaps it in. An invalid one is logged and the
// old config keeps running. It returns the new tick, or 0 if nothing changed.
func (r *Runner) reload(last map[string]time.Time) int {
	if r.Load == nil {
		return 0
	}
	cfg, err := r.Load()
	if err != nil {
		r.Log.Error("config reload failed", "err", err)
		return 0
	}
	old := map[string]config.Probe{}
	for _, p := range r.Cfg.Probes {
		old[p.Name] = p
	}
	var added, changed, removed []string
	for _, p := range cfg.Probes {
		o, ok := old[p.Name]
		switch {
		case !ok:
			added = append(added, p.Name)
			delete(last, p.Name)
		case !reflect.DeepEqual(o, p) || r.Cfg.EffectiveInterval(o) != cfg.EffectiveInterval(p):
			changed = append(changed, p.Name)
			delete(last, p.Name)
			if o.URL != p.URL {
				r.lat.forget(p.Name)
				delete(r.state, p.Name)
				delete(r.downSince, p.Name)
			}
		}
		delete(old, p.Name)
	}
	for name := range old {
		removed = append(removed, name)
		delete(last, name)
		r.lat.forget(name)
		delete(r.state, name)
		delete(r.downSince, name)
	}
	sort.Strings(removed)
	r.Cfg = cfg
	r.Reporter.Configure(cfg.APIURL, cfg.BatchSize)
	r.Log.Info("config reloaded", "probes", len(cfg.Probes), "tick_seconds", cfg.TickSeconds(), "added", len(added), "removed", len(removed), "changed", len(changed),
		"added_names", added, "removed_names", removed, "changed_names", changed)
	for _, p := range cfg.Probes {
		r.Log.Info("probe", "probe", p.Name, "url", p.URL, "method", p.EffectiveMethod())
	}
	r.warnStaleIntervals()
	config.LogDuplicates(cfg, r.Log)
	return cfg.TickSeconds()
}

// Run checks each probe on its own interval (all at start) until ctx is done.
// A signal on reload swaps in the config from Load; it is applied between
// cycles.
func (r *Runner) Run(ctx context.Context, reload <-chan struct{}) {
	r.warnStaleIntervals()
	tick := r.Cfg.TickSeconds()
	ticks, stop := r.NewTicker(time.Duration(tick) * time.Second)
	defer func() { stop() }()
	last := map[string]time.Time{}
	_ = r.cycleProbes(ctx, r.due(last))
	for {
		select {
		case <-ctx.Done():
			return
		case <-reload:
			if t := r.reload(last); t != 0 {
				if t != tick {
					stop()
					tick = t
					ticks, stop = r.NewTicker(time.Duration(tick) * time.Second)
				}
				// New or changed probes run now rather than at the next tick.
				if ps := r.due(last); len(ps) > 0 {
					_ = r.cycleProbes(ctx, ps)
				}
			}
		case <-ticks:
			if ctx.Err() != nil {
				return
			}
			if ps := r.due(last); len(ps) > 0 {
				_ = r.cycleProbes(ctx, ps)
			}
		}
	}
}
