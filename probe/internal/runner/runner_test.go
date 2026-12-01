package runner

import (
	"context"
	"encoding/json"
	"errors"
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
		Checker:   &check.Checker{Client: check.NewClient(), Now: time.Now},
		Reporter:  &report.Reporter{Client: http.DefaultClient, APIURL: apiURL, BatchSize: 100, Log: log},
		NewTicker: func(time.Duration) (<-chan time.Time, func()) { return ticks, func() {} },
		Log:       log,
	}, ticks
}

func TestRunImmediateThenTicksThenShutdown(t *testing.T) {
	var posts atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		posts.Add(1)
		w.WriteHeader(201)
	}))
	defer api.Close()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer target.Close()
	r, ticks := build(t, api.URL, target.URL, target.URL)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.Run(ctx); close(done) }()

	waitFor(t, func() bool { return posts.Load() == 1 }) // immediate cycle
	ticks <- time.Now()
	waitFor(t, func() bool { return posts.Load() == 2 })
	ticks <- time.Now()
	waitFor(t, func() bool { return posts.Load() == 3 })

	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not stop after cancel")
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

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("condition not met")
}

// fakeDoer answers fast URLs at once and holds "slow" until its context ends.
type fakeDoer struct{ fastDone chan string }

func (d *fakeDoer) Do(req *http.Request) (*http.Response, error) {
	if req.URL.Path == "/slow" {
		<-req.Context().Done()
		return nil, req.Context().Err()
	}
	d.fastDone <- req.URL.Path
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(""))}, nil
}

func TestSlowProbeDoesNotHoldUpOthers(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://t/slow", "http://t/a", "http://t/b", "http://t/c")
	d := &fakeDoer{fastDone: make(chan string, 3)}
	r.Checker = &check.Checker{Client: d, Now: time.Now}

	cycleDone := make(chan error, 1)
	go func() { cycleDone <- r.Cycle(context.Background()) }()
	for i := 0; i < 3; i++ { // all fast probes complete...
		<-d.fastDone
	}
	select { // ...while the cycle is still waiting on the slow one (1s timeout)
	case <-cycleDone:
		t.Fatal("cycle ended before the slow probe timed out")
	default:
	}
	if err := <-cycleDone; err != nil {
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
	d := &fakeDoer{fastDone: make(chan string, 2)}
	r.Checker = &check.Checker{Client: d, Now: time.Now}

	ctx, cancel := context.WithCancel(context.Background())
	cycleDone := make(chan error, 1)
	go func() { cycleDone <- r.Cycle(ctx) }()
	<-d.fastDone
	<-d.fastDone
	cancel() // slow probe is cut short; the two finished ones must survive
	if err := <-cycleDone; !errors.Is(err, context.Canceled) {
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
	d := &fakeDoer{fastDone: make(chan string, 1)}
	r.Checker = &check.Checker{Client: d, Now: time.Now}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-d.fastDone; cancel() }()
	_ = r.Cycle(ctx)
	if r.Reporter.Buffered() != 1 {
		t.Fatalf("buffered %d, want 1", r.Reporter.Buffered())
	}
}
