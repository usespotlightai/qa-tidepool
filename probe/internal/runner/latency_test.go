package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
)

func TestLatenciesNearestRank(t *testing.T) {
	var l latencies
	now := fixedNow()
	for i := 1; i <= 20; i++ {
		l.add("a", now, i*10)
	}
	if v, ok := l.p95("a", now); !ok || v != 190 {
		t.Fatalf("p95 of 10..200 = %d,%v want 190", v, ok)
	}
	l.add("b", now, 7)
	if v, ok := l.p95("b", now); !ok || v != 7 {
		t.Fatalf("single sample = %d,%v", v, ok)
	}
	if _, ok := l.p95("none", now); ok {
		t.Fatal("empty window reported a value")
	}
}

func TestLatenciesWindowEdge(t *testing.T) {
	var l latencies
	now := fixedNow()
	l.add("a", now.Add(-time.Hour), 900)             // exactly 1h old: out
	l.add("a", now.Add(-time.Hour+time.Second), 100) // 59m59s old: in
	if v, ok := l.p95("a", now); !ok || v != 100 {
		t.Fatalf("got %d,%v want 100", v, ok)
	}
	if n := len(l.byProbe["a"]); n != 1 {
		t.Fatalf("old sample not pruned: %d kept", n)
	}
	if _, ok := l.p95("a", now.Add(time.Hour)); ok {
		t.Fatal("expired samples still reported")
	}
	if l.total() != 0 {
		t.Fatalf("total = %d", l.total())
	}
}

// stubDoer answers each probe URL with a scripted status.
type stubDoer struct{ fail map[string]bool }

func (d stubDoer) Do(req *http.Request) (*http.Response, error) {
	code := 200
	if d.fail[req.URL.Host] {
		code = 500
	}
	return &http.Response{StatusCode: code, Body: http.NoBody}, nil
}

func p95Lines(t *testing.T, out *bytes.Buffer) []check.Result {
	t.Helper()
	return readLines(t, out.String())
}

func TestCycleStampsP95PerProbe(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, "http://a.test", "http://b.test")
	r.Checker.Client = stubDoer{fail: map[string]bool{"b.test": true}}
	var out bytes.Buffer
	r.Out = &out
	for i := 0; i < 2; i++ {
		if err := r.Cycle(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	res := p95Lines(t, &out)
	if len(res) != 4 {
		t.Fatalf("got %d results", len(res))
	}
	for _, x := range res {
		if x.P95MS == nil {
			t.Fatalf("%s missing p95_ms", x.Probe)
		}
	}
	if n := len(r.lat.byProbe["pa"]); n != 2 {
		t.Fatalf("pa samples = %d", n)
	}
	if n := len(r.lat.byProbe["pb"]); n != 2 { // failures count
		t.Fatalf("pb samples = %d", n)
	}
}

func TestCanceledHasNoSampleOrP95(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	r, _ := build(t, api.URL, jsonTargets(t)...)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_ = r.Cycle(ctx)
	if r.lat.total() != 0 {
		t.Fatalf("canceled results counted: %d", r.lat.total())
	}
}

func TestP95OmittedWithoutSamples(t *testing.T) {
	b, _ := json.Marshal(check.Result{Probe: "x"})
	if strings.Contains(string(b), "p95_ms") {
		t.Fatalf("p95_ms present: %s", b)
	}
	z := 0
	b, _ = json.Marshal(check.Result{Probe: "x", P95MS: &z})
	if !strings.Contains(string(b), `"p95_ms":0`) {
		t.Fatalf("zero p95 dropped: %s", b)
	}
}

func TestReloadForgetsRemovedAndURLChanged(t *testing.T) {
	r, _ := build(t, "http://api.test", "http://a.test", "http://b.test", "http://c.test")
	now := fixedNow()
	for _, n := range []string{"pa", "pb", "pc"} {
		r.lat.add(n, now, 5)
	}
	cfg := *r.Cfg
	cfg.Probes = []config.Probe{r.Cfg.Probes[0], r.Cfg.Probes[1]}
	cfg.Probes[1].URL = "http://b2.test"
	r.Load = func() (*config.Config, error) { return &cfg, nil }
	r.reload(map[string]time.Time{})
	if len(r.lat.byProbe["pa"]) != 1 {
		t.Fatal("unchanged probe lost history")
	}
	if _, ok := r.lat.byProbe["pb"]; ok {
		t.Fatal("changed probe kept history")
	}
	if _, ok := r.lat.byProbe["pc"]; ok {
		t.Fatal("removed probe kept history")
	}
}
