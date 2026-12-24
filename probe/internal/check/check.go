// Package check performs one HTTP probe and builds the result.
package check

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/http"
	"strings"
	"syscall"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
	"github.com/usespotlightai/qa-tidepool/probe/internal/version"
)

const (
	maxErrorLen = 500
	// maxBackoff caps the sleep before any one retry.
	maxBackoff = 10 * time.Second
	// maxBodyRead is how much of a response body is read; body_contains and
	// body_not_contains match only within it.
	maxBodyRead = 1 << 20
)

type redirectLimitKey struct{}

// redirectLimit is the per-probe limit carried by the request context.
func redirectLimit(ctx context.Context) int {
	if n, ok := ctx.Value(redirectLimitKey{}).(int); ok {
		return n
	}
	return config.DefaultMaxRedirects
}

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
	// ErrorDetail is the original error string when Error is a shortened TLS,
	// DNS or connection (reset, unreachable) text; it is logged by the runner and not sent to the API.
	ErrorDetail string `json:"-"`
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
	// Log receives one debug line per attempt; nil logs nothing.
	Log *slog.Logger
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

// CheckWithRetry runs Check, retrying a failure up to the probe's retries (else Retries) times with
// exponential backoff and full jitter. A cancelled context ends it at once.
func (c *Checker) CheckWithRetry(ctx context.Context, p config.Probe) Result {
	sleep, rnd := c.Sleep, c.Rand
	if sleep == nil {
		sleep = realSleep
	}
	if rnd == nil {
		rnd = rand.Int64N
	}
	retries := p.EffectiveRetries(c.Retries)
	attempts := 0
	for {
		res := c.Check(ctx, p)
		attempts++
		res.Attempts = attempts
		c.logAttempt(ctx, res, attempts)
		if res.OK || ctx.Err() != nil || (res.Error != nil && *res.Error == "canceled") {
			return res
		}
		if attempts > retries {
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

func (c *Checker) logAttempt(ctx context.Context, res Result, attempt int) {
	if c.Log == nil {
		return
	}
	var status any
	if res.StatusCode != nil {
		status = *res.StatusCode
	}
	errText := ""
	if res.Error != nil {
		errText = *res.Error
	}
	c.Log.DebugContext(ctx, "probe.attempt", "probe", res.Probe, "attempt", attempt, "ok", res.OK,
		"status_code", status, "latency_ms", res.LatencyMS, "error", errText)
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

// customHeaders rides on the request context so CheckRedirect knows which
// headers the probe added.
type customHeaders struct{ names []string }

type customHeadersKey struct{}

// NewClient returns an HTTP client that follows the probe's max_redirects
// (from the request context; 5 when absent). On a redirect to another host it
// drops the probe's custom headers, which Go would otherwise forward (it only
// strips Authorization and Cookie).
func NewClient() *http.Client {
	return &http.Client{
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			limit := redirectLimit(req.Context())
			if limit == 0 {
				return errors.New("redirect not followed (max_redirects is 0)")
			}
			if len(via) > limit {
				return fmt.Errorf("stopped after %d redirects", limit)
			}
			if ch, ok := via[0].Context().Value(customHeadersKey{}).(customHeaders); ok && req.URL.Host != via[0].URL.Host {
				for _, n := range ch.names {
					req.Header.Del(n)
				}
				if len(ch.names) > 0 {
					req.Host = ""
				}
			}
			return nil
		},
	}
}

// certExpiryError returns the failure text when the probe has min_cert_days
// and the leaf certificate expires sooner, in whole days (floored); else "".
func certExpiryError(p config.Probe, st *tls.ConnectionState, now time.Time) string {
	if p.MinCertDays == nil || st == nil || len(st.PeerCertificates) == 0 {
		return ""
	}
	remaining := st.PeerCertificates[0].NotAfter.Sub(now)
	if remaining >= time.Duration(*p.MinCertDays)*24*time.Hour {
		return ""
	}
	days := int(remaining / (24 * time.Hour))
	if days < 0 {
		days = 0
	}
	return fmt.Sprintf("tls: certificate expires in %d days", days)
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

	var errText, errDetail string
	var ms int // elapsed ms, measured once the response is read
	measured := false
	if len(p.Headers) > 0 {
		var names []string
		for n := range p.Headers {
			names = append(names, n)
		}
		cctx = context.WithValue(cctx, customHeadersKey{}, customHeaders{names})
	}
	req, err := http.NewRequestWithContext(context.WithValue(cctx, redirectLimitKey{}, p.EffectiveMaxRedirects()), p.EffectiveMethod(), p.URL, nil)
	if err == nil {
		for n, v := range p.Headers {
			if strings.EqualFold(n, "Host") {
				req.Host = v
			} else {
				req.Header.Set(n, v)
			}
		}
		req.Header.Set("User-Agent", version.UserAgent())
	}
	if err != nil {
		errText = err.Error()
	} else if resp, err := c.Client.Do(req); err != nil {
		errText, errDetail = describe(cctx, err)
	} else {
		var body []byte
		var readErr error
		if p.BodyContains != "" || p.BodyNotContains != "" {
			body, readErr = io.ReadAll(io.LimitReader(resp.Body, maxBodyRead))
		} else {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxBodyRead))
		}
		resp.Body.Close()
		ms, measured = int(c.Now().Sub(start)/time.Millisecond), true
		code := resp.StatusCode
		res.StatusCode = &code
		switch {
		case certExpiryError(p, resp.TLS, start) != "":
			errText = certExpiryError(p, resp.TLS, start)
		case !p.ExpectedStatus.Matches(code):
			errText = fmt.Sprintf("unexpected status %d %s", code, http.StatusText(code))
			errText = strings.TrimSpace(errText) + " (expected " + p.ExpectedStatus.String() + ")"
		case readErr != nil:
			errText, errDetail = describe(cctx, readErr)
		case !bodyOK(p, body):
			errText = "response body does not contain expected string"
		case p.BodyNotContains != "" && bytes.Contains(body, []byte(p.BodyNotContains)):
			errText = "response body contains forbidden string"
		case p.MaxLatencyMS != nil && ms > *p.MaxLatencyMS:
			errText = fmt.Sprintf("latency %dms exceeds max_latency_ms %d", ms, *p.MaxLatencyMS)
		default:
			res.OK = true
		}
	}
	if !measured {
		ms = int(c.Now().Sub(start) / time.Millisecond)
	}
	if ms > 0 {
		res.LatencyMS = ms
	}
	if errText != "" {
		if r := []rune(errText); len(r) > maxErrorLen {
			errText = string(r[:maxErrorLen])
		}
		res.Error = &errText
		res.ErrorDetail = errDetail
	}
	return res
}

// bodyOK reports whether body has the probe's body_contains string; an empty
// one means no check. Matching is case-sensitive.
func bodyOK(p config.Probe, body []byte) bool {
	return p.BodyContains == "" || bytes.Contains(body, []byte(p.BodyContains))
}

// describe turns a request error into a short text. detail is the original
// error string when the text was shortened for a TLS, DNS or connection
// (reset, unreachable) failure, else "".
func describe(ctx context.Context, err error) (short, detail string) {
	var ne net.Error
	var dnsErr *net.DNSError
	var invalid x509.CertificateInvalidError
	var unknownCA x509.UnknownAuthorityError
	var hostErr x509.HostnameError
	var recHdr tls.RecordHeaderError
	var alert *tls.AlertError
	switch {
	case errors.Is(err, context.DeadlineExceeded) || ctx.Err() == context.DeadlineExceeded:
		return "timeout", ""
	case errors.Is(err, context.Canceled):
		return "canceled", ""
	case errors.As(err, &dnsErr):
		switch {
		case dnsErr.IsNotFound:
			short = "dns: no such host"
		case dnsErr.IsTimeout:
			short = "dns: timeout"
		default:
			short = "dns: lookup failed"
		}
		return short, err.Error()
	case errors.As(err, &invalid):
		if invalid.Reason == x509.Expired {
			return "tls: certificate expired", err.Error()
		}
		return "tls: certificate invalid", err.Error()
	case errors.As(err, &unknownCA):
		return "tls: unknown certificate authority", err.Error()
	case errors.As(err, &hostErr):
		return "tls: hostname mismatch", err.Error()
	case errors.As(err, &recHdr):
		return "tls: not a TLS server", err.Error()
	case errors.As(err, &alert):
		return "tls: handshake failed", err.Error()
	case errors.As(err, &ne) && ne.Timeout():
		return "timeout", ""
	case errors.Is(err, syscall.ECONNREFUSED):
		return "connection refused", ""
	case errors.Is(err, syscall.ECONNRESET):
		return "connection reset", err.Error()
	case errors.Is(err, syscall.EHOSTUNREACH):
		return "host unreachable", err.Error()
	case errors.Is(err, syscall.ENETUNREACH):
		return "network unreachable", err.Error()
	}
	return err.Error(), ""
}
