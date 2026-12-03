// Package check performs one HTTP probe and builds the result.
package check

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"strings"
	"syscall"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
)

const (
	maxErrorLen  = 500
	maxRedirects = 5
	// maxBackoff caps the sleep before any one retry.
	maxBackoff = 10 * time.Second
)

// HTTPDoer is the part of *http.Client the checker needs.
type HTTPDoer interface {
	Do(*http.Request) (*http.Response, error)
}

// Result is one probe result, shaped as the API's POST /probes/results item.
type Result struct {
	Probe      string  `json:"probe"`
	ServiceID  int     `json:"service_id"`
	URL        string  `json:"url"`
	OK         bool    `json:"ok"`
	StatusCode *int    `json:"status_code"`
	LatencyMS  int     `json:"latency_ms"`
	Error      *string `json:"error"`
	CheckedAt  string  `json:"checked_at"`
	// P95MS is the nearest-rank p95 latency over the last hour; the runner
	// sets it, and it is omitted when there are no samples.
	P95MS *int `json:"p95_ms,omitempty"`

	// Attempts is how many checks ran for this result; not sent to the API.
	Attempts int `json:"-"`
}

// Checker runs probes. Client, Now, Sleep and Rand are injectable.
type Checker struct {
	Client HTTPDoer
	Now    func() time.Time
	// Retries is the number of retries after the first failed attempt.
	Retries int
	// RetryBase is the first backoff ceiling; it doubles per retry up to maxBackoff.
	RetryBase time.Duration
	// Sleep waits d or returns ctx's error; nil uses a real timer.
	Sleep func(ctx context.Context, d time.Duration) error
	// Rand returns a value in [0, n); nil uses math/rand/v2.
	Rand func(n int64) int64
}

func realSleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// backoffCeiling is the full-jitter upper bound before retry n (n >= 1).
func (c *Checker) backoffCeiling(n int) time.Duration {
	d := c.RetryBase
	for i := 1; i < n; i++ {
		if d >= maxBackoff/2 {
			return maxBackoff
		}
		d *= 2
	}
	if d > maxBackoff {
		return maxBackoff
	}
	return d
}

// CheckWithRetry runs Check, retrying a failure up to Retries times with
// exponential backoff and full jitter. A cancelled context ends it at once.
func (c *Checker) CheckWithRetry(ctx context.Context, p config.Probe) Result {
	sleep, rnd := c.Sleep, c.Rand
	if sleep == nil {
		sleep = realSleep
	}
	if rnd == nil {
		rnd = rand.Int64N
	}
	attempts := 0
	for {
		res := c.Check(ctx, p)
		attempts++
		res.Attempts = attempts
		if res.OK || ctx.Err() != nil || (res.Error != nil && *res.Error == "canceled") {
			return res
		}
		if attempts > c.Retries {
			if attempts > 1 {
				res.Error = withAttempts(*res.Error, attempts)
			}
			return res
		}
		ceil := c.backoffCeiling(attempts)
		var d time.Duration
		if ceil > 0 {
			d = time.Duration(rnd(int64(ceil)))
		}
		if err := sleep(ctx, d); err != nil {
			canceled := "canceled"
			res.Error = &canceled
			return res
		}
	}
}

// withAttempts appends the attempt count, truncating the text so the whole
// stays within maxErrorLen.
func withAttempts(text string, n int) *string {
	suffix := fmt.Sprintf(" (after %d attempts)", n)
	r := []rune(text)
	if keep := maxErrorLen - len([]rune(suffix)); len(r) > keep {
		r = r[:keep]
	}
	out := string(r) + suffix
	return &out
}

// NewClient returns an HTTP client that follows at most 5 redirects.
func NewClient() *http.Client {
	return &http.Client{
		CheckRedirect: func(_ *http.Request, via []*http.Request) error {
			if len(via) > maxRedirects {
				return fmt.Errorf("stopped after %d redirects", maxRedirects)
			}
			return nil
		},
	}
}

// Check runs one probe with its timeout.
func (c *Checker) Check(ctx context.Context, p config.Probe) Result {
	start := c.Now()
	res := Result{
		Probe:     p.Name,
		ServiceID: p.ServiceID,
		URL:       p.URL,
		CheckedAt: start.UTC().Format("2006-01-02T15:04:05.000Z"),
	}
	cctx, cancel := context.WithTimeout(ctx, time.Duration(p.TimeoutSeconds)*time.Second)
	defer cancel()

	var errText string
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, p.URL, nil)
	if err != nil {
		errText = err.Error()
	} else if resp, err := c.Client.Do(req); err != nil {
		errText = describe(cctx, err)
	} else {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		code := resp.StatusCode
		res.StatusCode = &code
		if matches(p.ExpectedStatus, code) {
			res.OK = true
		} else {
			errText = fmt.Sprintf("unexpected status %d %s", code, http.StatusText(code))
			errText = strings.TrimSpace(errText)
		}
	}
	if ms := int(c.Now().Sub(start) / time.Millisecond); ms > 0 {
		res.LatencyMS = ms
	}
	if errText != "" {
		if r := []rune(errText); len(r) > maxErrorLen {
			errText = string(r[:maxErrorLen])
		}
		res.Error = &errText
	}
	return res
}

func matches(expected, code int) bool {
	if expected == 0 {
		return code >= 200 && code < 300
	}
	return code == expected
}

func describe(ctx context.Context, err error) string {
	var ne net.Error
	switch {
	case errors.Is(err, context.DeadlineExceeded) || ctx.Err() == context.DeadlineExceeded ||
		(errors.As(err, &ne) && ne.Timeout()):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "connection refused"
	}
	return err.Error()
}
