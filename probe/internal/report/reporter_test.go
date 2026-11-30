package report

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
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
}

func (f *fake) handler(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	f.raw = body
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
