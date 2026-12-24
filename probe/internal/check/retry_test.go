package check

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// seqDoer answers each call from a script: a status code, or an error if code is 0.
type seqDoer struct {
	codes []int
	err   error
	calls int
}

func (d *seqDoer) Do(*http.Request) (*http.Response, error) {
	i := d.calls
	d.calls++
	if i >= len(d.codes) {
		i = len(d.codes) - 1
	}
	if d.codes[i] == 0 {
		return nil, d.err
	}
	return &http.Response{StatusCode: d.codes[i], Body: http.NoBody}, nil
}

type sleeps struct {
	ds     []time.Duration
	cancel func() // called on first sleep if set
}

func (s *sleeps) sleep(ctx context.Context, d time.Duration) error {
	s.ds = append(s.ds, d)
	if s.cancel != nil {
		s.cancel()
		return ctx.Err()
	}
	return nil
}

func retrying(d *seqDoer, retries int, s *sleeps, rnd func(int64) int64) *Checker {
	return &Checker{Client: d, Now: fakeClock(), Retries: retries, RetryBase: 200 * time.Millisecond, Sleep: s.sleep, Rand: rnd}
}

func maxRand(n int64) int64 { return n - 1 }

func TestRetryPassFirstTry(t *testing.T) {
	d, s := &seqDoer{codes: []int{200}}, &sleeps{}
	r := retrying(d, 2, s, maxRand).CheckWithRetry(context.Background(), probe("http://x"))
	if !r.OK || d.calls != 1 || len(s.ds) != 0 || r.Attempts != 1 || r.Error != nil {
		t.Fatalf("%+v calls=%d sleeps=%v", r, d.calls, s.ds)
	}
}

func TestRetryRecovers(t *testing.T) {
	d, s := &seqDoer{codes: []int{500, 503, 200}}, &sleeps{}
	r := retrying(d, 2, s, maxRand).CheckWithRetry(context.Background(), probe("http://x"))
	if !r.OK || r.Error != nil || d.calls != 3 || len(s.ds) != 2 || r.Attempts != 3 {
		t.Fatalf("%+v calls=%d sleeps=%v", r, d.calls, s.ds)
	}
}

func TestRetryExhausted(t *testing.T) {
	d, s := &seqDoer{codes: []int{500}}, &sleeps{}
	r := retrying(d, 2, s, maxRand).CheckWithRetry(context.Background(), probe("http://x"))
	if r.OK || d.calls != 3 || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error (expected 2xx) (after 3 attempts)" {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

func TestRetryTimeoutIsRetried(t *testing.T) {
	d, s := &seqDoer{codes: []int{0, 200}, err: context.DeadlineExceeded}, &sleeps{}
	r := retrying(d, 2, s, maxRand).CheckWithRetry(context.Background(), probe("http://x"))
	if !r.OK || d.calls != 2 {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

func TestRetriesZero(t *testing.T) {
	d, s := &seqDoer{codes: []int{500}}, &sleeps{}
	r := retrying(d, 0, s, maxRand).CheckWithRetry(context.Background(), probe("http://x"))
	if d.calls != 1 || len(s.ds) != 0 || strings.Contains(*r.Error, "attempts") {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

func TestBackoffBounds(t *testing.T) {
	d, s := &seqDoer{codes: []int{500}}, &sleeps{}
	var args []int64
	c := retrying(d, 8, s, func(n int64) int64 { args = append(args, n); return n - 1 })
	c.RetryBase = time.Second
	c.CheckWithRetry(context.Background(), probe("http://x"))
	want := []time.Duration{1, 2, 4, 8, 10, 10, 10, 10}
	for i, w := range want {
		if time.Duration(args[i]) != w*time.Second || s.ds[i] != w*time.Second-1 {
			t.Fatalf("retry %d: ceiling %v sleep %v, want %v", i+1, time.Duration(args[i]), s.ds[i], w*time.Second)
		}
	}
	// huge retry counts must not overflow
	if got := (&Checker{RetryBase: time.Second}).backoffCeiling(200); got != maxBackoff {
		t.Fatalf("ceiling %v", got)
	}
}

func TestBackoffZeroJitter(t *testing.T) {
	d, s := &seqDoer{codes: []int{500}}, &sleeps{}
	retrying(d, 2, s, func(int64) int64 { return 0 }).CheckWithRetry(context.Background(), probe("http://x"))
	if len(s.ds) != 2 || s.ds[0] != 0 || s.ds[1] != 0 {
		t.Fatalf("%v", s.ds)
	}
}

func TestLongErrorKeepsSuffix(t *testing.T) {
	d, s := &seqDoer{codes: []int{0}, err: errors.New(strings.Repeat("é", 600))}, &sleeps{}
	r := retrying(d, 1, s, maxRand).CheckWithRetry(context.Background(), probe("http://x"))
	if n := len([]rune(*r.Error)); n != maxErrorLen || !strings.HasSuffix(*r.Error, " (after 2 attempts)") {
		t.Fatalf("len %d: %q", n, *r.Error)
	}
}

func TestCancelDuringSleep(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	d, s := &seqDoer{codes: []int{500}}, &sleeps{cancel: cancel}
	r := retrying(d, 2, s, maxRand).CheckWithRetry(ctx, probe("http://x"))
	if r.Error == nil || *r.Error != "canceled" || d.calls != 1 {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

// bodyDoer answers 200 with each scripted body in turn, repeating the last.
type bodyDoer struct {
	bodies []string
	calls  int
}

func (d *bodyDoer) Do(*http.Request) (*http.Response, error) {
	i := d.calls
	d.calls++
	if i >= len(d.bodies) {
		i = len(d.bodies) - 1
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(d.bodies[i]))}, nil
}

func TestRetryBodyMismatchRecovers(t *testing.T) {
	d, s := &bodyDoer{bodies: []string{"error page", "all ok"}}, &sleeps{}
	c := &Checker{Client: d, Now: fakeClock(), Retries: 2, RetryBase: 200 * time.Millisecond, Sleep: s.sleep, Rand: maxRand}
	p := probe("http://x")
	p.BodyContains = "ok"
	r := c.CheckWithRetry(context.Background(), p)
	if !r.OK || r.Error != nil || d.calls != 2 || r.Attempts != 2 {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

func TestRetryBodyMismatchExhausted(t *testing.T) {
	d, s := &bodyDoer{bodies: []string{"error page"}}, &sleeps{}
	c := &Checker{Client: d, Now: fakeClock(), Retries: 2, RetryBase: 200 * time.Millisecond, Sleep: s.sleep, Rand: maxRand}
	p := probe("http://x")
	p.BodyContains = "ok"
	r := c.CheckWithRetry(context.Background(), p)
	if r.OK || d.calls != 3 || r.StatusCode == nil || *r.StatusCode != 200 || r.Error == nil ||
		*r.Error != "response body does not contain expected string (after 3 attempts)" {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

func intp(n int) *int { return &n }

func TestPerProbeRetriesOverride(t *testing.T) {
	for name, tc := range map[string]struct {
		global int
		probe  *int
		calls  int
		suffix string
	}{
		"zero beats global": {2, intp(0), 1, ""},
		"more than global":  {0, intp(3), 4, " (after 4 attempts)"},
		"fewer than global": {5, intp(1), 2, " (after 2 attempts)"},
		"nil uses global":   {2, nil, 3, " (after 3 attempts)"},
	} {
		d, s := &seqDoer{codes: []int{500}}, &sleeps{}
		p := probe("http://x")
		p.Retries = tc.probe
		r := retrying(d, tc.global, s, maxRand).CheckWithRetry(context.Background(), p)
		want := "unexpected status 500 Internal Server Error (expected 2xx)" + tc.suffix
		if d.calls != tc.calls || r.Error == nil || *r.Error != want || r.Attempts != tc.calls {
			t.Errorf("%s: calls=%d attempts=%d err=%v", name, d.calls, r.Attempts, r.Error)
		}
	}
}

// stepClock advances by steps[i] on the i-th call (cycling on the last), so
// each Check, which reads the clock twice, sees a chosen latency.
func stepClock(lat ...time.Duration) func() time.Time {
	var n int
	var cur time.Time = t0
	return func() time.Time {
		i := n
		n++
		if i%2 == 1 { // end-of-check read: advance by this attempt's latency
			k := i / 2
			if k >= len(lat) {
				k = len(lat) - 1
			}
			cur = cur.Add(lat[k])
		}
		return cur
	}
}

func slowChecker(d *seqDoer, retries int, lat ...time.Duration) *Checker {
	return &Checker{Client: d, Now: stepClock(lat...), Retries: retries, RetryBase: time.Millisecond, Sleep: (&sleeps{}).sleep, Rand: maxRand}
}

func TestMaxLatencyExceeded(t *testing.T) {
	p := probe("http://x")
	p.MaxLatencyMS = ptr(1000)
	r := slowChecker(&seqDoer{codes: []int{200}}, 0, 1500*time.Millisecond).Check(context.Background(), p)
	if r.OK || r.Error == nil || *r.Error != "latency 1500ms exceeds max_latency_ms 1000" || r.StatusCode == nil || *r.StatusCode != 200 || r.LatencyMS != 1500 {
		t.Fatalf("%+v", r)
	}
}

func TestMaxLatencyBoundaryAndUnset(t *testing.T) {
	p := probe("http://x")
	p.MaxLatencyMS = ptr(1000)
	if r := slowChecker(&seqDoer{codes: []int{200}}, 0, time.Second).Check(context.Background(), p); !r.OK {
		t.Fatalf("equal to limit should pass: %+v", r)
	}
	if r := slowChecker(&seqDoer{codes: []int{200}}, 0, time.Hour).Check(context.Background(), probe("http://x")); !r.OK {
		t.Fatalf("no limit should pass: %+v", r)
	}
}

func TestMaxLatencyKeepsRealFailure(t *testing.T) {
	p := probe("http://x")
	p.MaxLatencyMS = ptr(10)
	r := slowChecker(&seqDoer{codes: []int{500}}, 0, time.Second).Check(context.Background(), p)
	if r.OK || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error (expected 2xx)" {
		t.Fatalf("%+v", r)
	}
}

func TestMaxLatencyRetried(t *testing.T) {
	p := probe("http://x")
	p.MaxLatencyMS = ptr(1000)
	d := &seqDoer{codes: []int{200}}
	r := slowChecker(d, 2, 2*time.Second, 100*time.Millisecond).CheckWithRetry(context.Background(), p)
	if !r.OK || r.Attempts != 2 || d.calls != 2 {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
	d = &seqDoer{codes: []int{200}}
	r = slowChecker(d, 2, 2*time.Second).CheckWithRetry(context.Background(), p)
	if r.OK || r.Attempts != 3 || *r.Error != "latency 2000ms exceeds max_latency_ms 1000 (after 3 attempts)" {
		t.Fatalf("%+v", r)
	}
	zero := 0
	p.Retries = &zero
	d = &seqDoer{codes: []int{200}}
	if r = slowChecker(d, 2, 2*time.Second).CheckWithRetry(context.Background(), p); d.calls != 1 || r.OK {
		t.Fatalf("%+v calls=%d", r, d.calls)
	}
}

func ptr(n int) *int { return &n }

func TestRetryCertExpiry(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer srv.Close()
	var calls int
	notAfter := srv.Certificate().NotAfter
	c := &Checker{Client: srv.Client(), Now: func() time.Time { calls++; return notAfter.Add(-48 * time.Hour) }, Retries: 2, RetryBase: 200 * time.Millisecond, Sleep: (&sleeps{}).sleep, Rand: maxRand}
	p := probe(srv.URL)
	p.MinCertDays = ptr(30)
	r := c.CheckWithRetry(context.Background(), p)
	if r.OK || r.Error == nil || *r.Error != "tls: certificate expires in 2 days (after 3 attempts)" {
		t.Fatalf("%+v %v", r, r.Error)
	}
}

func TestRetryLogsEachAttemptAtDebug(t *testing.T) {
	var buf strings.Builder
	log := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	d, s := &seqDoer{codes: []int{500, 200}}, &sleeps{}
	c := retrying(d, 2, s, maxRand)
	c.Log = log
	c.CheckWithRetry(context.Background(), probe("http://x"))
	out := buf.String()
	if n := strings.Count(out, "msg=probe.attempt"); n != 2 {
		t.Fatalf("want 2 probe.attempt lines, got %d:\n%s", n, out)
	}
	for _, want := range []string{"attempt=1", "ok=false", "status_code=500", "attempt=2", "ok=true", "status_code=200", "latency_ms="} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
}
