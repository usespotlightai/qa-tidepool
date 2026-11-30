package runner

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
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
