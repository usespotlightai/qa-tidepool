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
	return &Runner{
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
	go func() { r.Run(ctx); close(done) }()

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
