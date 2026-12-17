package report

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
	"github.com/usespotlightai/qa-tidepool/probe/internal/version"
)

func results(n int) []check.Result {
	out := make([]check.Result, n)
	for i := range out {
		out[i] = check.Result{Probe: "p" + strconv.Itoa(i), ServiceID: 1, URL: "http://x", OK: true, CheckedAt: "2026-01-01T00:00:00.000Z"}
	}
	return out
}

type fake struct {
	mu      sync.Mutex
	codes   []int // status per request; last repeats
	batches [][]check.Result
	raw     []byte
	ua      string
}

func (f *fake) handler(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	f.raw = body
	f.ua = r.Header.Get("User-Agent")
	var req struct{ Results []check.Result }
	_ = json.Unmarshal(body, &req)
	code := f.codes[min(len(f.batches), len(f.codes)-1)]
	f.batches = append(f.batches, req.Results)
	if r.URL.Path != "/probes/results" || r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
		code = 404
	}
	w.WriteHeader(code)
	_, _ = w.Write([]byte(`{}`))
}

func setup(codes ...int) (*fake, *httptest.Server) {
	f := &fake{codes: codes}
	return f, httptest.NewServer(http.HandlerFunc(f.handler))
}

func TestBodyMatchesContract(t *testing.T) {
	f, srv := setup(201)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	code := 200
	msg := "boom"
	r.Add([]check.Result{
		{Probe: "a", ServiceID: 2, URL: "http://x", OK: true, StatusCode: &code, LatencyMS: 12, CheckedAt: "2026-01-01T00:00:00.000Z"},
		{Probe: "b", ServiceID: 2, URL: "http://y", Error: &msg, CheckedAt: "2026-01-01T00:00:00.000Z"},
	})
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	var body map[string][]map[string]any
	if err := json.Unmarshal(f.raw, &body); err != nil {
		t.Fatal(err)
	}
	items := body["results"]
	if len(items) != 2 {
		t.Fatalf("%s", f.raw)
	}
	for _, k := range []string{"probe", "service_id", "url", "ok", "status_code", "latency_ms", "error", "checked_at"} {
		if _, ok := items[0][k]; !ok {
			t.Fatalf("missing key %s in %s", k, f.raw)
		}
	}
	if len(items[0]) != 8 || items[0]["status_code"] != float64(200) || items[0]["error"] != nil {
		t.Fatalf("%v", items[0])
	}
	if items[1]["status_code"] != nil || items[1]["error"] != "boom" || items[1]["ok"] != false {
		t.Fatalf("%v", items[1])
	}
}

func TestBodyDoesNotContainAttempts(t *testing.T) {
	f, srv := setup(201)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	res := check.Result{Probe: "a", ServiceID: 2, URL: "http://x", OK: true, CheckedAt: "2026-01-01T00:00:00.000Z", Attempts: 3}
	r.Add([]check.Result{res})
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	var body map[string][]map[string]any
	if err := json.Unmarshal(f.raw, &body); err != nil {
		t.Fatal(err)
	}
	items := body["results"]
	if len(items) != 1 {
		t.Fatalf("%s", f.raw)
	}
	if _, ok := items[0]["attempts"]; ok {
		t.Fatalf("attempts should not be in POST body: %v", items[0])
	}
}

func TestUserAgent(t *testing.T) {
	f, srv := setup(201)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	r.Add(results(1))
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ua != version.UserAgent() {
		t.Fatalf("User-Agent = %q, want %q", f.ua, version.UserAgent())
	}
}

func TestBatching(t *testing.T) {
	f, srv := setup(201)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	r.Add(results(250))
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.batches) != 3 || len(f.batches[0]) != 100 || len(f.batches[1]) != 100 || len(f.batches[2]) != 50 {
		t.Fatalf("batches: %d", len(f.batches))
	}
	if r.Buffered() != 0 {
		t.Fatal("buffer not empty")
	}
}

func TestRetryThenSuccess(t *testing.T) {
	f, srv := setup(503, 201)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	r.Add(results(3))
	if err := r.Flush(context.Background()); err == nil {
		t.Fatal("want error on 503")
	}
	if r.Buffered() != 3 {
		t.Fatalf("buffered %d", r.Buffered())
	}
	r.Add(results(2))
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.batches) != 2 || len(f.batches[1]) != 5 || r.Buffered() != 0 {
		t.Fatalf("batches %d buffered %d", len(f.batches), r.Buffered())
	}
}

func TestClientErrorDrops(t *testing.T) {
	f, srv := setup(400)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	r.Add(results(3))
	if err := r.Flush(context.Background()); err != nil {
		t.Fatalf("4xx should not be a reporting failure: %v", err)
	}
	if r.Buffered() != 0 {
		t.Fatal("batch not dropped")
	}
	if err := r.Flush(context.Background()); err != nil || len(f.batches) != 1 {
		t.Fatalf("second flush sent again: %d", len(f.batches))
	}
}

func TestTooManyRequestsKeepsBuffer(t *testing.T) {
	f, srv := setup(429, 201)
	defer srv.Close()
	var logs bytes.Buffer
	log := slog.New(slog.NewTextHandler(&logs, nil))
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100, Log: log}
	r.Add(results(3))
	if err := r.Flush(context.Background()); err == nil {
		t.Fatal("429 should be a reporting failure")
	}
	if r.Buffered() != 3 {
		t.Fatalf("buffered = %d, want 3", r.Buffered())
	}
	if out := logs.String(); !strings.Contains(out, "report failed") || !strings.Contains(out, "retry=true") || !strings.Contains(out, "status=429") {
		t.Fatalf("log = %s", out)
	}
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.Buffered() != 0 || len(f.batches) != 2 || len(f.batches[1]) != 3 {
		t.Fatalf("retry did not resend the same 3 results: %d batches, buffered %d", len(f.batches), r.Buffered())
	}
}

func TestTooManyRequestsKeepsLaterChunks(t *testing.T) {
	f, srv := setup(201, 429)
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 2}
	r.Add(results(5))
	if err := r.Flush(context.Background()); err == nil {
		t.Fatal("429 should be a reporting failure")
	}
	if r.Buffered() != 3 || len(f.batches) != 2 {
		t.Fatalf("buffered %d, requests %d; want 3 and 2", r.Buffered(), len(f.batches))
	}
}

func TestOtherClientErrorsDrop(t *testing.T) {
	for _, code := range []int{404, 413} {
		_, srv := setup(code)
		r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
		r.Add(results(3))
		if err := r.Flush(context.Background()); err != nil || r.Buffered() != 0 {
			t.Fatalf("%d: err=%v buffered=%d", code, err, r.Buffered())
		}
		srv.Close()
	}
}

func TestBufferCap(t *testing.T) {
	r := &Reporter{MaxBuffer: 1000}
	r.Add(results(900))
	r.Add(results(300))
	if r.Buffered() != 1000 {
		t.Fatalf("buffered %d", r.Buffered())
	}
	if r.buf[0].Probe != "p200" { // oldest 200 of first batch dropped
		t.Fatalf("first is %s", r.buf[0].Probe)
	}
}

func TestBufferCapSmall(t *testing.T) {
	r := &Reporter{MaxBuffer: 5}
	r.Add(results(8))
	if r.Buffered() != 5 || r.buf[0].Probe != "p3" {
		t.Fatalf("buffered %d first %s", r.Buffered(), r.buf[0].Probe)
	}
}

func TestUnreachableKeepsBuffer(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	r := &Reporter{Client: http.DefaultClient, APIURL: url, BatchSize: 100}
	r.Add(results(4))
	if err := r.Flush(context.Background()); err == nil {
		t.Fatal("want error")
	}
	if r.Buffered() != 4 {
		t.Fatalf("buffered %d", r.Buffered())
	}
}

func TestAddAndBufferedDoNotBlockDuringFlush(t *testing.T) {
	entered := make(chan struct{}, 10)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		entered <- struct{}{}
		<-release
		w.WriteHeader(201)
	}))
	defer srv.Close()
	defer srv.CloseClientConnections()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100}
	r.Add(results(2))
	flushed := make(chan error, 1)
	go func() { flushed <- r.Flush(context.Background()) }()
	<-entered // flush is now blocked inside the API call

	done := make(chan int, 1)
	go func() { r.Add(results(3)); done <- r.Buffered() }()
	select {
	case n := <-done:
		if n != 5 {
			t.Fatalf("buffered %d, want 5", n)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Add/Buffered blocked while flush in flight")
	}
	close(release)
	if err := <-flushed; err != nil {
		t.Fatal(err)
	}
	// the flush loop picks up what was added meanwhile; nothing is lost or left over
	if got := r.Buffered(); got != 0 {
		t.Fatalf("buffered %d, want 0", got)
	}
}

func TestFlushDeadline(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { <-release }))
	defer srv.Close()
	defer close(release)
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, FlushTimeout: 50 * time.Millisecond}
	r.Add(results(2))
	err := r.Flush(context.Background())
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("want deadline exceeded, got %v", err)
	}
	if r.Buffered() != 2 {
		t.Fatalf("buffered %d, want 2 kept", r.Buffered())
	}
}

func TestConcurrentAddFlushNoLossNoDuplicates(t *testing.T) {
	var mu sync.Mutex
	seen := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var body struct{ Results []check.Result }
		_ = json.NewDecoder(req.Body).Decode(&body)
		mu.Lock()
		for _, res := range body.Results {
			seen[res.Probe]++
		}
		mu.Unlock()
		w.WriteHeader(201)
	}))
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 7}
	const total = 300
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < total; i++ {
			r.Add([]check.Result{{Probe: "r" + strconv.Itoa(i), ServiceID: 1, URL: "http://x"}})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 30; i++ {
			_ = r.Flush(context.Background())
		}
	}()
	wg.Wait()
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(seen) != total {
		t.Fatalf("got %d distinct results, want %d", len(seen), total)
	}
	for k, n := range seen {
		if n != 1 {
			t.Fatalf("%s sent %d times", k, n)
		}
	}
	if r.Buffered() != 0 {
		t.Fatalf("buffered %d", r.Buffered())
	}
}

func TestOverflowDuringFlushDoesNotCorruptBuffer(t *testing.T) {
	entered := make(chan struct{}, 10)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		entered <- struct{}{}
		<-release
		w.WriteHeader(201)
	}))
	defer srv.Close()
	r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 2, MaxBuffer: 4}
	r.Add(results(2))
	flushed := make(chan error, 1)
	go func() { flushed <- r.Flush(context.Background()) }()
	<-entered
	more := results(5) // overflow trims the in-flight chunk and more
	for i := range more {
		more[i].Probe = "n" + strconv.Itoa(i)
	}
	r.Add(more)
	close(release)
	<-flushed
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.buf) != 0 {
		// the flush loop continues until empty, so nothing may remain
		t.Fatalf("left %d results", len(r.buf))
	}
}

func TestReportLogsCarryDuration(t *testing.T) {
	cases := []struct {
		name string
		code int
		msg  string
	}{
		{"ok", 201, "report ok"},
		{"rejected", 400, "report rejected"},
		{"server error", 500, "report failed"},
		{"unexpected status", 302, "report failed"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				time.Sleep(50 * time.Millisecond)
				w.WriteHeader(c.code)
			}))
			defer srv.Close()
			var logs bytes.Buffer
			r := &Reporter{Client: srv.Client(), APIURL: srv.URL, BatchSize: 100, Log: slog.New(slog.NewTextHandler(&logs, nil))}
			r.Add(results(1))
			_ = r.Flush(context.Background())
			out := logs.String()
			m := regexp.MustCompile(`duration=(\S+)`).FindStringSubmatch(out)
			if !strings.Contains(out, c.msg) || m == nil {
				t.Fatalf("log = %s", out)
			}
			d, err := time.ParseDuration(m[1])
			if err != nil || d < 50*time.Millisecond {
				t.Fatalf("duration %q (%v), want >= 50ms", m[1], err)
			}
		})
	}
}

func TestUnreachableLogsDuration(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	var logs bytes.Buffer
	r := &Reporter{Client: http.DefaultClient, APIURL: url, BatchSize: 100, Log: slog.New(slog.NewTextHandler(&logs, nil))}
	r.Add(results(1))
	_ = r.Flush(context.Background())
	if out := logs.String(); !strings.Contains(out, "report failed") || !strings.Contains(out, "duration=") {
		t.Fatalf("log = %s", out)
	}
}
