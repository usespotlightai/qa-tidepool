package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
	"github.com/usespotlightai/qa-tidepool/probe/internal/report"
)

var fixedNow = func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }

// recv waits for ch; the timeout is only a hang guard that fires on failure.
func recv[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for event")
		panic("unreachable")
	}
}

func build(t *testing.T, apiURL string, targets ...string) (*Runner, chan time.Time) {
	t.Helper()
	cfg := &config.Config{APIURL: apiURL, IntervalSeconds: 30, BatchSize: 100}
	for i, u := range targets {
		cfg.Probes = append(cfg.Probes, config.Probe{Name: "p" + string(rune('a'+i)), ServiceID: 1, URL: u, TimeoutSeconds: 5})
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	ticks := make(chan time.Time)
	// Each reading of the clock is one global interval later, so every tick finds all probes due.
	clock := fixedNow()
	return &Runner{
		Now:       func() time.Time { clock = clock.Add(30 * time.Second); return clock },
		Cfg:       cfg,
		Checker:   &check.Checker{Client: check.NewClient(), Now: fixedNow},
		Reporter:  &report.Reporter{Client: http.DefaultClient, APIURL: apiURL, BatchSize: 100, Log: log},
		NewTicker: func(time.Duration) (<-chan time.Time, func()) { return ticks, func() {} },
		Log:       log,
	}, ticks
}

func TestRunImmediateThenTicksThenShutdown(t *testing.T) {
	var posts atomic.Int32
	posted := make(chan struct{}, 10)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		posts.Add(1)
		posted <- struct{}{}
		w.WriteHeader(201)
	}))
	defer api.Close()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer target.Close()
	r, ticks := build(t, api.URL, target.URL, target.URL)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.Run(ctx, nil); close(done) }()

	recv(t, posted) // immediate cycle
	ticks <- fixedNow()
	recv(t, posted)
	ticks <- fixedNow()
	recv(t, posted)

	cancel()
	recv(t, done)
	if n := posts.Load(); n != 3 {
		t.Fatalf("posts %d, want 3", n)
	}
}

func TestCycleReportsFailureWhenAPIDown(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(502) }))
	defer api.Close()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer target.Close()
	r, _ := build(t, api.URL, target.URL)
	if err := r.Cycle(context.Background()); err == nil {
		t.Fatal("want error")
	}
	if r.Reporter.Buffered() != 1 {
		t.Fatalf("buffered %d", r.Reporter.Buffered())
	}
}

func TestCycleSuccess(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://127.0.0.1:1")
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
}

// fakeDoer answers fast URLs at once and holds "slow" until release is closed
// or its context ends.
type fakeDoer struct {
	fastDone chan string
	release  chan struct{}
}

func (d *fakeDoer) Do(req *http.Request) (*http.Response, error) {
	if req.URL.Path == "/slow" {
		select {
		case <-d.release:
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(""))}, nil
		case <-req.Context().Done():
			return nil, req.Context().Err()
		}
	}
	d.fastDone <- req.URL.Path
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(""))}, nil
}

func TestSlowProbeDoesNotHoldUpOthers(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://t/slow", "http://t/a", "http://t/b", "http://t/c")
	d := &fakeDoer{fastDone: make(chan string, 3), release: make(chan struct{})}
	r.Checker = &check.Checker{Client: d, Now: fixedNow}

	cycleDone := make(chan error, 1)
	go func() { cycleDone <- r.Cycle(context.Background()) }()
	for i := 0; i < 3; i++ { // all fast probes complete...
		recv(t, d.fastDone)
	}
	select { // ...while the cycle is still waiting on the slow one, which is held
	case <-cycleDone:
		t.Fatal("cycle ended before the slow probe was released")
	default:
	}
	close(d.release)
	if err := recv(t, cycleDone); err != nil {
		t.Fatal(err)
	}
}

func TestShutdownKeepsCollectedResults(t *testing.T) {
	var got atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var body struct{ Results []check.Result }
		_ = json.NewDecoder(req.Body).Decode(&body)
		got.Add(int32(len(body.Results)))
		w.WriteHeader(201)
	}))
	defer api.Close()
	r, _ := build(t, api.URL, "http://t/slow", "http://t/a", "http://t/b")
	d := &fakeDoer{fastDone: make(chan string, 2), release: make(chan struct{})}
	r.Checker = &check.Checker{Client: d, Now: fixedNow}

	ctx, cancel := context.WithCancel(context.Background())
	cycleDone := make(chan error, 1)
	go func() { cycleDone <- r.Cycle(ctx) }()
	recv(t, d.fastDone)
	recv(t, d.fastDone)
	cancel() // slow probe is cut short; the two finished ones must survive
	if err := recv(t, cycleDone); !errors.Is(err, context.Canceled) {
		t.Fatalf("want context.Canceled, got %v", err)
	}
	if got.Load() != 2 {
		t.Fatalf("flushed %d results on shutdown, want 2 (canceled probe excluded)", got.Load())
	}
	if r.Reporter.Buffered() != 0 {
		t.Fatalf("buffered %d", r.Reporter.Buffered())
	}
}

func TestShutdownBuffersWhenAPIDown(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://t/a")
	d := &fakeDoer{fastDone: make(chan string, 1), release: make(chan struct{})}
	r.Checker = &check.Checker{Client: d, Now: fixedNow}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-d.fastDone; cancel() }()
	_ = r.Cycle(ctx)
	if r.Reporter.Buffered() != 1 {
		t.Fatalf("buffered %d, want 1", r.Reporter.Buffered())
	}
}

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) { return 0, errors.New("boom") }

func jsonTargets(t *testing.T) []string {
	var urls []string
	for i := 0; i < 3; i++ {
		s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
		t.Cleanup(s.Close)
		urls = append(urls, s.URL)
	}
	return urls
}

func readLines(t *testing.T, out string) []check.Result {
	t.Helper()
	if out == "" || !strings.HasSuffix(out, "\n") {
		t.Fatalf("output %q must end with newline", out)
	}
	var got []check.Result
	for _, l := range strings.Split(strings.TrimSuffix(out, "\n"), "\n") {
		var res check.Result
		if err := json.Unmarshal([]byte(l), &res); err != nil {
			t.Fatalf("line %q: %v", l, err)
		}
		got = append(got, res)
	}
	return got
}

func readLinesAsMap(t *testing.T, out string) []map[string]any {
	t.Helper()
	if out == "" || !strings.HasSuffix(out, "\n") {
		t.Fatalf("output %q must end with newline", out)
	}
	var got []map[string]any
	for _, l := range strings.Split(strings.TrimSuffix(out, "\n"), "\n") {
		var res map[string]any
		if err := json.Unmarshal([]byte(l), &res); err != nil {
			t.Fatalf("line %q: %v", l, err)
		}
		got = append(got, res)
	}
	return got
}

func TestEmitOrderedLines(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, jsonTargets(t)...)
	var out bytes.Buffer
	r.Out = &out
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := readLines(t, out.String())
	if len(got) != 3 {
		t.Fatalf("lines %d, want 3", len(got))
	}
	for i, res := range got {
		if want := fmt.Sprintf("p%c", 'a'+i); res.Probe != want {
			t.Fatalf("line %d probe %q, want %q", i, res.Probe, want)
		}
	}
}

func TestEmitDespiteReportFailure(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer api.Close()
	r, _ := build(t, api.URL, jsonTargets(t)...)
	var out bytes.Buffer
	r.Out = &out
	if err := r.Cycle(context.Background()); err == nil {
		t.Fatal("want flush error")
	}
	if got := readLines(t, out.String()); len(got) != 3 {
		t.Fatalf("lines %d, want 3", len(got))
	}
}

func TestEmitNilAndWriteFailure(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, jsonTargets(t)...)
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.Out = failWriter{}
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatalf("write failure changed result: %v", err)
	}
}

func TestEmitSkipsCanceledOnShutdown(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, jsonTargets(t)...)
	var out bytes.Buffer
	r.Out = &out
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_ = r.Cycle(ctx)
	if out.Len() != 0 {
		t.Fatalf("canceled results printed: %q", out.String())
	}
}

func TestShutdownDuringRetryIsDropped(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()
	r, _ := build(t, api.URL, bad.URL)
	ctx, cancel := context.WithCancel(context.Background())
	r.Checker.Retries = 2
	r.Checker.RetryBase = time.Second
	r.Checker.Sleep = func(ctx context.Context, _ time.Duration) error { cancel(); return ctx.Err() }
	var out bytes.Buffer
	r.Out = &out
	_ = r.Cycle(ctx)
	if out.Len() != 0 {
		t.Fatalf("canceled retry printed: %q", out.String())
	}
}

func TestEmitIncludesAttemptsInJSON(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, jsonTargets(t)...)
	var out bytes.Buffer
	r.Out = &out
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := readLinesAsMap(t, out.String())
	if len(got) != 3 {
		t.Fatalf("lines %d, want 3", len(got))
	}
	for i, line := range got {
		attempts, ok := line["attempts"]
		if !ok {
			t.Fatalf("line %d missing attempts field", i)
		}
		if attempts != float64(1) {
			t.Fatalf("line %d attempts %v, want 1", i, attempts)
		}
	}
}

func TestEmitAttemptsWithRetries(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	var attempt atomic.Int32
	flaky := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempt.Add(1)
		if attempt.Load() > 1 {
			w.WriteHeader(200)
		} else {
			w.WriteHeader(500)
		}
	}))
	defer flaky.Close()
	r, _ := build(t, api.URL, flaky.URL)
	r.Checker.Retries = 2
	r.Checker.RetryBase = 1 * time.Millisecond
	var out bytes.Buffer
	r.Out = &out
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := readLinesAsMap(t, out.String())
	if len(got) != 1 {
		t.Fatalf("lines %d, want 1", len(got))
	}
	attempts, ok := got[0]["attempts"]
	if !ok {
		t.Fatal("missing attempts field")
	}
	if attempts != float64(2) {
		t.Fatalf("attempts %v, want 2 (failed once, then succeeded)", attempts)
	}
}

func TestEmitAttemptsAfterExhaustingRetries(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()
	r, _ := build(t, api.URL, bad.URL)
	r.Checker.Retries = 2
	r.Checker.RetryBase = 1 * time.Millisecond
	var out bytes.Buffer
	r.Out = &out
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := readLinesAsMap(t, out.String())
	if len(got) != 1 {
		t.Fatalf("lines %d, want 1", len(got))
	}
	attempts, ok := got[0]["attempts"]
	if !ok {
		t.Fatal("missing attempts field")
	}
	if attempts != float64(3) {
		t.Fatalf("attempts %v, want 3 (exhausted retries)", attempts)
	}
	errStr, ok := got[0]["error"]
	if !ok || !strings.Contains(errStr.(string), "(after 3 attempts)") {
		t.Fatalf("error should end with (after 3 attempts), got %v", errStr)
	}
}

func probeCfg(api string, probes ...config.Probe) *config.Config {
	return &config.Config{APIURL: api, IntervalSeconds: 30, BatchSize: 100, Probes: probes}
}

func TestRunPerProbeIntervalsAndReload(t *testing.T) {
	hits := make(chan string, 100)
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, req *http.Request) { hits <- req.URL.Path }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, ticks := build(t, api.URL, target.URL)
	mk := func(name, path string, iv int) config.Probe {
		return config.Probe{Name: name, ServiceID: 1, URL: target.URL + path, TimeoutSeconds: 1, IntervalSeconds: iv}
	}
	r.Cfg = probeCfg(api.URL, mk("fast", "/fast", 5), mk("slow", "/slow", 15))
	var mu sync.Mutex
	now := fixedNow()
	r.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	advance := func(d time.Duration) time.Time { mu.Lock(); defer mu.Unlock(); now = now.Add(d); return now }
	loaded := probeCfg(api.URL, mk("fast", "/fast", 5), mk("new", "/new", 5))
	loadErr := errors.New("boom")
	loads := make(chan struct{}, 10)
	r.Load = func() (*config.Config, error) { defer func() { loads <- struct{}{} }(); return loaded, loadErr }
	reload := make(chan struct{}, 1)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.Run(ctx, reload); close(done) }()
	got := func(n int) map[string]int {
		m := map[string]int{}
		for range n {
			m[recv(t, hits)]++
		}
		return m
	}
	if m := got(2); m["/fast"] != 1 || m["/slow"] != 1 {
		t.Fatalf("start: %v", m)
	}
	ticks <- advance(5 * time.Second)
	if m := got(1); m["/fast"] != 1 {
		t.Fatalf("t=5: %v", m)
	}
	ticks <- advance(10 * time.Second) // t=15: slow is due again, fast too
	if m := got(2); m["/fast"] != 1 || m["/slow"] != 1 {
		t.Fatalf("t=15: %v", m)
	}

	// Invalid reload keeps the old config.
	reload <- struct{}{}
	recv(t, loads)
	ticks <- advance(5 * time.Second)
	if m := got(1); m["/fast"] != 1 {
		t.Fatalf("after bad reload: %v", m)
	}

	// Valid reload: "new" runs at once, "slow" is gone.
	loadErr = nil // safe: the Run goroutine is idle after the tick above
	reload <- struct{}{}
	if m := got(1); m["/new"] != 1 {
		t.Fatalf("after reload: %v", m)
	}
	ticks <- advance(5 * time.Second)
	if m := got(2); m["/fast"] != 1 || m["/new"] != 1 {
		t.Fatalf("post reload tick: %v", m)
	}
	cancel()
	recv(t, done)
	if len(r.Cfg.Probes) != 2 || r.Cfg.Probes[1].Name != "new" {
		t.Fatalf("cfg not swapped: %+v", r.Cfg.Probes)
	}
}

func TestReloadFailureLogsAndKeepsConfig(t *testing.T) {
	var buf bytes.Buffer
	r, _ := build(t, "http://api", "http://x")
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	old := r.Cfg
	r.Load = func() (*config.Config, error) { return nil, errors.New("invalid config: bad") }
	if r.reload(map[string]time.Time{}) != 0 || r.Cfg != old {
		t.Fatal("config changed on failed reload")
	}
	if !strings.Contains(buf.String(), "config reload failed") || !strings.Contains(buf.String(), "invalid config: bad") {
		t.Fatalf("log: %s", buf.String())
	}
}

func TestReloadExpectedStatusChangeRunsAtOnce(t *testing.T) {
	r, _ := build(t, "http://api", "http://x")
	r.Cfg.Probes[0].ExpectedStatus = config.Codes(200)
	var buf bytes.Buffer
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	p := r.Cfg.Probes[0]
	p.ExpectedStatus = config.Codes(200, 204)
	r.Load = func() (*config.Config, error) { return probeCfg("http://api", p), nil }
	last := map[string]time.Time{"pa": fixedNow()}
	r.reload(last)
	if _, ok := last["pa"]; ok || !strings.Contains(buf.String(), "changed=1") {
		t.Fatalf("changed expected_status not picked up: last=%v log=%s", last, buf.String())
	}
	// The same list again is not a change.
	buf.Reset()
	last["pa"] = fixedNow()
	r.reload(last)
	if _, ok := last["pa"]; !ok || !strings.Contains(buf.String(), "changed=0") {
		t.Fatalf("identical expected_status counted as change: last=%v log=%s", last, buf.String())
	}
}

func TestReloadKeepsBufferAndAppliesAPIURL(t *testing.T) {
	r, _ := build(t, "http://old", "http://x")
	r.Reporter.Add([]check.Result{{}})
	r.Load = func() (*config.Config, error) {
		c := probeCfg("http://new", config.Probe{Name: "pa", ServiceID: 1, URL: "http://x", TimeoutSeconds: 5})
		c.BatchSize = 7
		return c, nil
	}
	r.reload(map[string]time.Time{})
	if r.Reporter.APIURL != "http://new" || r.Reporter.BatchSize != 7 || r.Reporter.Buffered() != 1 {
		t.Fatalf("reporter %+v buffered %d", r.Reporter, r.Reporter.Buffered())
	}
}

func TestDueToleratesTickJitter(t *testing.T) {
	r, _ := build(t, "http://127.0.0.1:1", "http://127.0.0.1:1")
	now := fixedNow()
	r.Now = func() time.Time { return now }
	last := map[string]time.Time{}
	if len(r.due(last)) != 1 {
		t.Fatal("first call should run the probe")
	}
	// Ticks wake alternately 1ms early and 1ms late relative to the interval.
	for i, d := range []time.Duration{30*time.Second - time.Millisecond, 30*time.Second + time.Millisecond, 30*time.Second - time.Millisecond} {
		now = now.Add(d)
		if len(r.due(last)) != 1 {
			t.Fatalf("tick %d: probe skipped under jitter", i)
		}
	}
}

const staleMsg = "probe interval exceeds API freshness window"

// staleWarned returns the probe names named in stale-interval warnings.
func staleWarned(log string) []string {
	var names []string
	for _, line := range strings.Split(log, "\n") {
		if !strings.Contains(line, "level=WARN") || !strings.Contains(line, staleMsg) {
			continue
		}
		for _, f := range strings.Fields(line) {
			if n, ok := strings.CutPrefix(f, "probe="); ok {
				names = append(names, n)
			}
		}
	}
	return names
}

func TestRunWarnsOnStaleIntervalsAtStartup(t *testing.T) {
	var buf bytes.Buffer
	r, _ := build(t, "http://127.0.0.1:1")
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Reporter.Log = r.Log
	mk := func(name string, iv int) config.Probe {
		return config.Probe{Name: name, ServiceID: 1, URL: "http://127.0.0.1:1", TimeoutSeconds: 1, IntervalSeconds: iv}
	}
	r.Cfg = probeCfg("http://127.0.0.1:1", mk("over", 181), mk("edge", 180), mk("fast", 30))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r.Run(ctx, nil)
	got := staleWarned(buf.String())
	if len(got) != 1 || got[0] != "over" {
		t.Fatalf("warned %v; log:\n%s", got, buf.String())
	}
	if !strings.Contains(buf.String(), "interval_seconds=181 max_fresh_seconds=180") {
		t.Fatalf("log: %s", buf.String())
	}
}

func TestRunWarnsOnEffectiveInterval(t *testing.T) {
	var buf bytes.Buffer
	r, _ := build(t, "http://127.0.0.1:1", "http://127.0.0.1:1", "http://127.0.0.1:1")
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Reporter.Log = r.Log
	r.Cfg.IntervalSeconds = 240
	r.Cfg.Probes[1].IntervalSeconds = 60
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r.Run(ctx, nil)
	got := staleWarned(buf.String())
	if len(got) != 1 || got[0] != "pa" || !strings.Contains(buf.String(), "interval_seconds=240") {
		t.Fatalf("warned %v; log:\n%s", got, buf.String())
	}
}

func TestReloadWarnsOnStaleIntervals(t *testing.T) {
	var buf bytes.Buffer
	r, _ := build(t, "http://api", "http://x")
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Cfg.Probes[0].IntervalSeconds = 60
	iv := 300
	r.Load = func() (*config.Config, error) {
		return probeCfg("http://api", config.Probe{Name: "pa", ServiceID: 1, URL: "http://x", TimeoutSeconds: 5, IntervalSeconds: iv}), nil
	}
	r.reload(map[string]time.Time{})
	if got := staleWarned(buf.String()); len(got) != 1 || got[0] != "pa" {
		t.Fatalf("warned %v; log:\n%s", got, buf.String())
	}

	buf.Reset()
	iv = 120
	r.reload(map[string]time.Time{})
	if !strings.Contains(buf.String(), "config reloaded") {
		t.Fatalf("log: %s", buf.String())
	}
	if got := staleWarned(buf.String()); len(got) != 0 {
		t.Fatalf("warned %v after valid reload; log:\n%s", got, buf.String())
	}
}

func TestReloadWarnsOnDuplicateURLsAndApplies(t *testing.T) {
	var buf bytes.Buffer
	r, _ := build(t, "http://api", "http://x")
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Load = func() (*config.Config, error) {
		return probeCfg("http://api",
			config.Probe{Name: "pa", ServiceID: 1, URL: "http://x", TimeoutSeconds: 5},
			config.Probe{Name: "pb", ServiceID: 1, URL: "http://x/", TimeoutSeconds: 5}), nil
	}
	if r.reload(map[string]time.Time{}) == 0 || len(r.Cfg.Probes) != 2 {
		t.Fatalf("config not applied: %+v", r.Cfg.Probes)
	}
	out := buf.String()
	if strings.Count(out, "duplicate probe url") != 1 || !strings.Contains(out, "probe=pa duplicate=pb") {
		t.Fatalf("log: %s", out)
	}
	buf.Reset()
	r.Load = func() (*config.Config, error) {
		return probeCfg("http://api", config.Probe{Name: "pa", ServiceID: 1, URL: "http://x", TimeoutSeconds: 5}), nil
	}
	r.reload(map[string]time.Time{})
	if strings.Contains(buf.String(), "duplicate probe url") {
		t.Fatalf("unexpected warning: %s", buf.String())
	}
}

func countLogLines(log string, msg string) int {
	count := 0
	for _, line := range strings.Split(log, "\n") {
		if strings.Contains(line, msg) {
			count++
		}
	}
	return count
}

func TestCycleLastDown(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	good := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer good.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()
	r, _ := build(t, api.URL, good.URL, bad.URL, bad.URL)
	r.Checker.Retries = 0
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.LastDown != 2 {
		t.Fatalf("LastDown = %d, want 2", r.LastDown)
	}
	r, _ = build(t, api.URL, good.URL)
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.LastDown != 0 {
		t.Fatalf("LastDown = %d, want 0", r.LastDown)
	}
}

func TestProbeStateUpOnFirstSuccess(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://127.0.0.1:1")
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "probe.up") {
		t.Fatalf("first success should not log probe.up: %s", buf.String())
	}
}

func TestProbeStateDownOnFirstFailureLogsOnce(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()
	r, _ := build(t, api.URL, bad.URL)
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Checker.Retries = 0
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if countLogLines(buf.String(), "probe.down") != 1 {
		t.Fatalf("expected 1 probe.down, got: %s", buf.String())
	}
	if !strings.Contains(buf.String(), "msg=probe.down") {
		t.Fatalf("probe.down message should be present: %s", buf.String())
	}
}

func TestProbeStateTransitions(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()
	good := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer good.Close()

	r, _ := build(t, api.URL, bad.URL)
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Checker.Retries = 0

	// Cycle 1: bad fails, logs probe.down
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if countLogLines(buf.String(), "probe.down") != 1 {
		t.Fatalf("cycle 1: expected 1 probe.down: %s", buf.String())
	}

	// Cycle 2: bad still fails, no additional log
	buf.Reset()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "probe.down") {
		t.Fatalf("cycle 2: should not log probe.down when already down: %s", buf.String())
	}

	// Update config to make the bad probe point to good URL
	r.Cfg.Probes[0].URL = good.URL

	// Cycle 3: now good, logs probe.up
	buf.Reset()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if countLogLines(buf.String(), "probe.up") != 1 {
		t.Fatalf("cycle 3: expected 1 probe.up: %s", buf.String())
	}
}

func TestProbeStateRecoveryOnRetry(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	var attempt atomic.Int32
	flaky := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempt.Add(1)
		if attempt.Load() > 1 {
			w.WriteHeader(200)
		} else {
			w.WriteHeader(500)
		}
	}))
	defer flaky.Close()

	r, _ := build(t, api.URL, flaky.URL)
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Checker.Retries = 1
	r.Checker.RetryBase = 1 * time.Millisecond

	// Cycle with retry: first fails, retries and succeeds, no probe.down logged
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "probe.down") {
		t.Fatalf("recovered on retry should not log probe.down: %s", buf.String())
	}
}

func TestProbeStateCancelledDoesNotFlip(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://t/slow", "http://t/fast")
	d := &fakeDoer{fastDone: make(chan string, 1), release: make(chan struct{})}
	r.Checker = &check.Checker{Client: d, Now: fixedNow}
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))

	ctx, cancel := context.WithCancel(context.Background())
	cycleDone := make(chan error, 1)
	go func() { cycleDone <- r.Cycle(ctx) }()
	recv(t, d.fastDone)
	cancel()
	if err := recv(t, cycleDone); !errors.Is(err, context.Canceled) {
		t.Fatalf("want context.Canceled, got %v", err)
	}
	// No probe.down or probe.up logged for canceled probe
	if strings.Contains(buf.String(), "probe.down") || strings.Contains(buf.String(), "probe.up") {
		t.Fatalf("canceled result should not log state changes: %s", buf.String())
	}
}

func TestProbeStateReloadUnchangedDoesNotRelog(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()

	r, _ := build(t, api.URL, bad.URL)
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Checker.Retries = 0

	// First cycle: logs probe.down
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if countLogLines(buf.String(), "probe.down") != 1 {
		t.Fatalf("cycle 1: expected 1 probe.down: %s", buf.String())
	}

	// Reload with same probe config
	buf.Reset()
	r.Load = func() (*config.Config, error) {
		return probeCfg(api.URL, r.Cfg.Probes[0]), nil
	}
	r.reload(map[string]time.Time{})
	if strings.Contains(buf.String(), "probe.down") {
		t.Fatalf("reload unchanged probe should not re-log probe.down: %s", buf.String())
	}
}

func TestProbeStateReloadURLChangeResetsState(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer bad.Close()
	good := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer good.Close()

	r, _ := build(t, api.URL, bad.URL)
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Checker.Retries = 0

	// First cycle: logs probe.down
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if countLogLines(buf.String(), "probe.down") != 1 {
		t.Fatalf("cycle 1: expected 1 probe.down: %s", buf.String())
	}

	// Reload with changed URL (now good)
	buf.Reset()
	newProbe := r.Cfg.Probes[0]
	newProbe.URL = good.URL
	r.Load = func() (*config.Config, error) {
		return probeCfg(api.URL, newProbe), nil
	}
	r.reload(map[string]time.Time{})

	// Now cycle with the new URL: should not log probe.down since it's now working (first-time good = no log)
	buf.Reset()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "probe.down") {
		t.Fatalf("URL changed probe that now works should not log probe.down: %s", buf.String())
	}
}

// gateDoer counts in-flight requests and records the peak; each request holds
// for a moment so overlapping ones can be seen.
type gateDoer struct {
	cur, peak atomic.Int32
}

func (d *gateDoer) Do(req *http.Request) (*http.Response, error) {
	n := d.cur.Add(1)
	defer d.cur.Add(-1)
	for {
		p := d.peak.Load()
		if n <= p || d.peak.CompareAndSwap(p, n) {
			break
		}
	}
	time.Sleep(20 * time.Millisecond)
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(""))}, nil
}

func TestConcurrencyLimitsParallelChecks(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	for _, tc := range []struct{ limit, want int }{{3, 3}, {0, 20}} {
		urls := make([]string, 20)
		for i := range urls {
			urls[i] = fmt.Sprintf("http://example.invalid/%d", i)
		}
		r, _ := build(t, api.URL, urls...)
		d := &gateDoer{}
		r.Checker.Client = d
		r.Concurrency = tc.limit
		var out bytes.Buffer
		r.Out = &out
		if err := r.Cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
		if got := int(d.peak.Load()); tc.limit > 0 && got != tc.want || tc.limit == 0 && got <= 3 {
			t.Fatalf("limit %d: peak in flight %d, want %d", tc.limit, got, tc.want)
		}
		if n := strings.Count(out.String(), "\n"); n != 20 {
			t.Fatalf("limit %d: %d results emitted, want 20", tc.limit, n)
		}
	}
}

func TestConcurrencyCancelWhileWaitingForSlot(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://example.invalid/slow", "http://example.invalid/slow", "http://example.invalid/slow")
	// Like the real client, a request made with a canceled context fails at once.
	r.Checker.Client = ctxDoer{&fakeDoer{fastDone: make(chan string, 3), release: make(chan struct{})}}
	r.Concurrency = 1
	var out bytes.Buffer
	r.Out = &out
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- r.Cycle(ctx) }()
	time.Sleep(50 * time.Millisecond) // one slow probe holds the only slot, the others wait for it
	cancel()
	if err := recv(t, done); !errors.Is(err, context.Canceled) {
		t.Fatalf("Cycle err %v, want canceled", err)
	}
	if out.Len() != 0 {
		t.Fatalf("canceled results were emitted: %q", out.String())
	}
}

type ctxDoer struct{ next *fakeDoer }

func (d ctxDoer) Do(req *http.Request) (*http.Response, error) {
	if err := req.Context().Err(); err != nil {
		return nil, err
	}
	return d.next.Do(req)
}

func TestProbeDownLogsErrDetailForTLS(t *testing.T) {
	var buf bytes.Buffer
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer bad.Close()
	r, _ := build(t, api.URL, bad.URL)
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	r.Checker.Retries = 0
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	if !strings.Contains(out, `err="tls: unknown certificate authority"`) || !strings.Contains(out, "err_detail=") {
		t.Fatalf("missing err/err_detail: %s", out)
	}
}

func TestReloadLogsProbeNames(t *testing.T) {
	var buf bytes.Buffer
	r, _ := build(t, "http://api", "http://x")
	r.Cfg.Probes = []config.Probe{
		{Name: "pa", ServiceID: 1, URL: "http://x", TimeoutSeconds: 5},
		{Name: "pb", ServiceID: 2, URL: "http://y", TimeoutSeconds: 5},
	}
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	cfgs := []*config.Config{
		probeCfg("http://api",
			config.Probe{Name: "pa", ServiceID: 1, URL: "http://x2", TimeoutSeconds: 5},
			config.Probe{Name: "pc", ServiceID: 3, URL: "http://z", TimeoutSeconds: 5}),
	}
	cfgs = append(cfgs, probeCfg("http://api", cfgs[0].Probes...))
	i := 0
	r.Load = func() (*config.Config, error) { i++; return cfgs[i-1], nil }
	r.reload(map[string]time.Time{})
	out := buf.String()
	for _, want := range []string{"added_names=[pc]", "removed_names=[pb]", "changed_names=[pa]", "added=1", "removed=1", "changed=1"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in log:\n%s", want, out)
		}
	}
	buf.Reset()
	r.reload(map[string]time.Time{})
	out = buf.String()
	for _, want := range []string{"added_names=[]", "removed_names=[]", "changed_names=[]", "added=0", "removed=0", "changed=0"} {
		if !strings.Contains(out, want) {
			t.Fatalf("no-op: missing %q in log:\n%s", want, out)
		}
	}
}

func TestDryRunNeverReports(t *testing.T) {
	var posts atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { posts.Add(1); w.WriteHeader(500) }))
	defer api.Close()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer target.Close()
	var buf bytes.Buffer
	r, _ := build(t, api.URL, target.URL, "http://127.0.0.1:1")
	r.DryRun = true
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := r.Cycle(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("shutdown: %v", err)
	}
	if posts.Load() != 0 || r.Reporter.Buffered() != 0 {
		t.Fatalf("posts %d buffered %d", posts.Load(), r.Reporter.Buffered())
	}
	log := buf.String()
	for _, want := range []string{"probe.result", "reported=false", "probe.down", "dry_run=true"} {
		if !strings.Contains(log, want) {
			t.Fatalf("log missing %q:\n%s", want, log)
		}
	}
}

func slowLog(t *testing.T, results []check.Result, timeout int) string {
	t.Helper()
	var buf bytes.Buffer
	r := &Runner{Log: slog.New(slog.NewTextHandler(&buf, nil))}
	probes := make([]config.Probe, len(results))
	for i := range probes {
		probes[i] = config.Probe{Name: fmt.Sprintf("p%d", i), TimeoutSeconds: timeout}
	}
	r.warnSlow(probes, results)
	return buf.String()
}

func TestWarnSlow(t *testing.T) {
	out := slowLog(t, []check.Result{
		{OK: true, LatencyMS: 801, Attempts: 2},
		{OK: true, LatencyMS: 800},
		{OK: true, LatencyMS: 100},
		{OK: false, LatencyMS: 900},
		{OK: true, LatencyMS: 0},
	}, 1)
	if n := strings.Count(out, "probe.slow"); n != 1 {
		t.Fatalf("want 1 probe.slow, got %d:\n%s", n, out)
	}
	for _, want := range []string{"level=WARN", "probe=p0", "latency_ms=801", "timeout_seconds=1"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in %s", want, out)
		}
	}
}

func TestCycleSlowCheckLogsAndStillPasses(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(900 * time.Millisecond)
	}))
	defer target.Close()
	r, _ := build(t, api.URL, target.URL)
	r.Cfg.Probes[0].TimeoutSeconds = 1
	r.Checker.Now = time.Now
	var buf bytes.Buffer
	r.Log = slog.New(slog.NewTextHandler(&buf, nil))
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(buf.String(), "probe.slow") || !strings.Contains(buf.String(), "up=1 down=0") {
		t.Fatalf("unexpected log:\n%s", buf.String())
	}
}

// downForSetup builds a runner whose probe reads its URL from *target and whose
// clock is set by the returned pointer, so tests control the time between cycles.
func downForSetup(t *testing.T, buf *bytes.Buffer, json bool) (*Runner, *time.Time, *string, func()) {
	t.Helper()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	good := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	r, _ := build(t, api.URL, bad.URL)
	if json {
		r.Log = slog.New(slog.NewJSONHandler(buf, nil))
	} else {
		r.Log = slog.New(slog.NewTextHandler(buf, nil))
	}
	r.Checker.Retries = 0
	clock := fixedNow()
	r.Now = func() time.Time { return clock }
	return r, &clock, &good.URL, func() { api.Close(); bad.Close(); good.Close() }
}

func TestProbeUpLogsDownFor(t *testing.T) {
	var buf bytes.Buffer
	r, clock, good, done := downForSetup(t, &buf, false)
	defer done()
	cycle := func() {
		t.Helper()
		if err := r.Cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	cycle() // down at t0
	*clock = clock.Add(30 * time.Second)
	cycle() // still down
	r.Cfg.Probes[0].URL = *good
	*clock = clock.Add(60 * time.Second)
	buf.Reset()
	cycle()
	if !strings.Contains(buf.String(), "msg=probe.up") || !strings.Contains(buf.String(), "down_for=1m30s") {
		t.Fatalf("expected probe.up with down_for=1m30s: %s", buf.String())
	}
}

func TestProbeUpDownForMeasuredFromLatestDown(t *testing.T) {
	var buf bytes.Buffer
	r, clock, good, done := downForSetup(t, &buf, false)
	defer done()
	bad := r.Cfg.Probes[0].URL
	cycle := func(url string, advance time.Duration) {
		t.Helper()
		r.Cfg.Probes[0].URL = url
		*clock = clock.Add(advance)
		buf.Reset()
		if err := r.Cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	cycle(bad, 0)
	cycle(*good, 2*time.Minute)
	cycle(bad, 10*time.Minute)
	cycle(*good, 45*time.Second)
	if !strings.Contains(buf.String(), "down_for=45s") {
		t.Fatalf("second recovery should count from the second down: %s", buf.String())
	}
}

func TestProbeFirstSuccessHasNoDownFor(t *testing.T) {
	var buf bytes.Buffer
	r, _, good, done := downForSetup(t, &buf, false)
	defer done()
	r.Cfg.Probes[0].URL = *good
	for i := 0; i < 2; i++ {
		if err := r.Cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if strings.Contains(buf.String(), "down_for") || strings.Contains(buf.String(), "probe.up") {
		t.Fatalf("a probe that was never down logs no probe.up or down_for: %s", buf.String())
	}
}

func TestProbeUpAfterReloadURLChangeHasNoDownFor(t *testing.T) {
	var buf bytes.Buffer
	r, clock, good, done := downForSetup(t, &buf, false)
	defer done()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	newProbe := r.Cfg.Probes[0]
	newProbe.URL = *good
	apiURL := r.Cfg.APIURL
	r.Load = func() (*config.Config, error) { return probeCfg(apiURL, newProbe), nil }
	r.reload(map[string]time.Time{})
	*clock = clock.Add(time.Minute)
	buf.Reset()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "down_for") {
		t.Fatalf("reload with a changed URL should drop the down time: %s", buf.String())
	}
}

func TestProbeUpDownForIsStringInJSON(t *testing.T) {
	var buf bytes.Buffer
	r, clock, good, done := downForSetup(t, &buf, true)
	defer done()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	r.Cfg.Probes[0].URL = *good
	*clock = clock.Add(90 * time.Second)
	buf.Reset()
	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	var line map[string]any
	for _, l := range strings.Split(buf.String(), "\n") {
		if strings.Contains(l, `"msg":"probe.up"`) {
			if err := json.Unmarshal([]byte(l), &line); err != nil {
				t.Fatalf("%v: %s", err, l)
			}
		}
	}
	if v, ok := line["down_for"].(string); !ok || v != "1m30s" {
		t.Fatalf("down_for should be the string 1m30s: %v", line["down_for"])
	}
}

func TestDisabledProbeIsNotCheckedOrReported(t *testing.T) {
	var posted atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		if strings.Contains(string(b), "/off") {
			t.Errorf("disabled probe reported: %s", b)
		}
		posted.Add(1)
		w.WriteHeader(201)
	}))
	defer api.Close()
	var hits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/off" {
			hits.Add(1)
		}
	}))
	defer target.Close()
	r, _ := build(t, api.URL, target.URL+"/on", target.URL+"/off")
	off := false
	r.Cfg.Probes[1].Enabled = &off

	if err := r.Cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := r.due(map[string]time.Time{}); len(got) != 1 || got[0].Name != "pa" {
		t.Fatalf("due: %+v", got)
	}
	if hits.Load() != 0 || posted.Load() != 1 {
		t.Fatalf("hits on disabled probe %d, posts %d", hits.Load(), posted.Load())
	}
}
