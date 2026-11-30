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

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
)

// DefaultMaxBuffer is the most results kept while the API is unreachable.
const DefaultMaxBuffer = 1000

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

	mu  sync.Mutex
	buf []check.Result
}

func (r *Reporter) logger() *slog.Logger {
	if r.Log != nil {
		return r.Log
	}
	return slog.New(slog.NewTextHandler(io.Discard, nil))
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
		r.logger().Warn("buffer overflow", "dropped", over)
	}
}

// Flush sends the buffer in chunks. A network error or 5xx keeps that chunk
// and everything after it and returns an error; a 4xx drops the chunk.
func (r *Reporter) Flush(ctx context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	size := r.BatchSize
	if size <= 0 || size > 100 {
		size = 100
	}
	for len(r.buf) > 0 {
		n := min(size, len(r.buf))
		chunk := r.buf[:n]
		status, body, err := r.post(ctx, chunk)
		switch {
		case err != nil:
			r.logger().Warn("report failed", "retry", true, "buffered", len(r.buf), "err", err)
			return err
		case status >= 500:
			err := fmt.Errorf("api returned %d", status)
			r.logger().Warn("report failed", "retry", true, "buffered", len(r.buf), "err", err, "body", body)
			return err
		case status >= 400:
			r.logger().Error("report rejected", "dropped", n, "status", status, "body", body)
		case status >= 200 && status < 300:
			r.logger().Info("report ok", "accepted", n)
		default:
			err := fmt.Errorf("unexpected api status %d", status)
			r.logger().Warn("report failed", "retry", true, "buffered", len(r.buf), "err", err)
			return err
		}
		r.buf = append([]check.Result(nil), r.buf[n:]...)
	}
	return nil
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
	resp, err := r.Client.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	return resp.StatusCode, string(b), nil
}
