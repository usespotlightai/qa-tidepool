// Package report buffers probe results and posts them to the Tidepool API.
package report

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
	"github.com/usespotlightai/qa-tidepool/probe/internal/version"
)

// DefaultMaxBuffer is the most results kept while the API is unreachable.
const DefaultMaxBuffer = 1000

// DefaultFlushTimeout bounds one Flush so a hung API cannot stall a cycle. It
// is shorter than the shortest sensible interval.
const DefaultFlushTimeout = 10 * time.Second

// HTTPDoer is the part of *http.Client the reporter needs.
type HTTPDoer interface {
	Do(*http.Request) (*http.Response, error)
}

// Reporter sends buffered results in batches.
type Reporter struct {
	Client    HTTPDoer
	APIURL    string
	BatchSize int
	MaxBuffer int
	Log       *slog.Logger
	// FlushTimeout bounds one Flush; zero means DefaultFlushTimeout.
	FlushTimeout time.Duration

	flushMu sync.Mutex // serialises Flush; never held with mu across a network call
	mu      sync.Mutex // guards buf and base only
	buf     []check.Result
	base    int // sequence number of buf[0]; grows as results leave the buffer
}

func (r *Reporter) logger() *slog.Logger {
	if r.Log != nil {
		return r.Log
	}
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

// Configure replaces the API URL and batch size, keeping the buffer. Call it
// only from the goroutine that calls Flush.
func (r *Reporter) Configure(apiURL string, batchSize int) {
	r.APIURL = apiURL
	r.BatchSize = batchSize
}

// Buffered returns the number of results waiting to be sent.
func (r *Reporter) Buffered() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.buf)
}

// Add appends results, dropping the oldest beyond MaxBuffer.
func (r *Reporter) Add(results []check.Result) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.buf = append(r.buf, results...)
	max := r.MaxBuffer
	if max <= 0 {
		max = DefaultMaxBuffer
	}
	if over := len(r.buf) - max; over > 0 {
		r.buf = append([]check.Result(nil), r.buf[over:]...)
		r.base += over
		r.logger().Warn("buffer overflow", "dropped", over)
	}
}

// Flush sends the buffer in chunks. A network error, 5xx or 429 keeps that chunk
// and everything after it and returns an error; any other 4xx drops the chunk. The
// buffer lock is held only to copy and trim, never across a network call, and
// the whole flush is bounded by FlushTimeout. Only one Flush runs at a time.
func (r *Reporter) Flush(ctx context.Context) error {
	r.flushMu.Lock()
	defer r.flushMu.Unlock()
	timeout := r.FlushTimeout
	if timeout <= 0 {
		timeout = DefaultFlushTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	size := r.BatchSize
	if size <= 0 || size > 100 {
		size = 100
	}
	for {
		r.mu.Lock()
		if len(r.buf) == 0 {
			r.mu.Unlock()
			return nil
		}
		n := min(size, len(r.buf))
		chunk := append([]check.Result(nil), r.buf[:n]...)
		end := r.base + n // sequence number just past the chunk
		buffered := len(r.buf)
		r.mu.Unlock()

		start := time.Now()
		status, body, err := r.post(ctx, chunk)
		d := time.Since(start)
		switch {
		case err != nil:
			r.logger().Warn("report failed", "retry", true, "buffered", buffered, "duration", d, "err", err)
			return err
		case status >= 500 || status == http.StatusTooManyRequests:
			err := fmt.Errorf("api returned %d", status)
			r.logger().Warn("report failed", "retry", true, "status", status, "buffered", buffered, "duration", d, "err", err, "body", body)
			return err
		case status >= 400:
			r.logger().Error("report rejected", "dropped", n, "status", status, "duration", d, "body", body)
		case status >= 200 && status < 300:
			r.logger().Info("report ok", "accepted", n, "duration", d)
		default:
			err := fmt.Errorf("unexpected api status %d", status)
			r.logger().Warn("report failed", "retry", true, "buffered", buffered, "duration", d, "err", err)
			return err
		}
		r.mu.Lock()
		// Add may have trimmed the oldest results meanwhile; drop only what is left of the chunk.
		if drop := min(end-r.base, len(r.buf)); drop > 0 {
			r.buf = append([]check.Result(nil), r.buf[drop:]...)
			r.base += drop
		}
		r.mu.Unlock()
	}
}

func (r *Reporter) post(ctx context.Context, chunk []check.Result) (int, string, error) {
	payload, err := json.Marshal(struct {
		Results []check.Result `json:"results"`
	}{chunk})
	if err != nil {
		return 0, "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.APIURL+"/probes/results", bytes.NewReader(payload))
	if err != nil {
		return 0, "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", version.UserAgent())
	resp, err := r.Client.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	return resp.StatusCode, string(b), nil
}
