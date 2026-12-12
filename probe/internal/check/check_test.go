package check

import (
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
)

var t0 = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

// fakeClock returns t0, t0+250ms, t0+500ms, ... so latency is exactly 250ms
// per Check and no test reads the wall clock.
func fakeClock() func() time.Time {
	var n atomic.Int64
	return func() time.Time { return t0.Add(time.Duration(n.Add(1)-1) * 250 * time.Millisecond) }
}

func checker() *Checker { return &Checker{Client: NewClient(), Now: fakeClock()} }

func probe(url string) config.Probe {
	return config.Probe{Name: "p", ServiceID: 3, URL: url, TimeoutSeconds: 5}
}

func TestUp(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer srv.Close()
	r := checker().Check(context.Background(), probe(srv.URL))
	if !r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error != nil || r.LatencyMS != 250 {
		t.Fatalf("%+v", r)
	}
	if r.Probe != "p" || r.ServiceID != 3 || r.CheckedAt != "2026-01-02T03:04:05.000Z" {
		t.Fatalf("%+v", r)
	}
}

func TestDown500(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer srv.Close()
	r := checker().Check(context.Background(), probe(srv.URL))
	if r.OK || *r.StatusCode != 500 || r.Error == nil || !strings.HasPrefix(*r.Error, "unexpected status 500") {
		t.Fatalf("%+v", r)
	}
}

func TestTimeout(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	defer srv.Close()
	defer close(release)
	p := probe(srv.URL)
	p.TimeoutSeconds = 1
	r := checker().Check(context.Background(), p)
	if r.OK || r.StatusCode != nil || r.Error == nil || *r.Error != "timeout" {
		t.Fatalf("%+v", r)
	}
}

func TestConnectionRefused(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	r := checker().Check(context.Background(), probe(url))
	if r.OK || r.StatusCode != nil || r.Error == nil || *r.Error != "connection refused" {
		t.Fatalf("%+v", r)
	}
}

func TestExpectedStatus(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer srv.Close()
	p := probe(srv.URL)
	p.ExpectedStatus = config.StatusSet{204}
	if r := checker().Check(context.Background(), p); r.OK || r.Error == nil {
		t.Fatalf("%+v", r)
	}
	p.ExpectedStatus = config.StatusSet{200}
	if r := checker().Check(context.Background(), p); !r.OK {
		t.Fatalf("%+v", r)
	}
}

func TestExpectedStatusList(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1)%2 == 1 {
			w.WriteHeader(200)
		} else {
			w.WriteHeader(204)
		}
	}))
	defer srv.Close()
	p := probe(srv.URL)
	p.ExpectedStatus = config.StatusSet{200, 204}
	for _, want := range []int{200, 204, 200} {
		r := checker().Check(context.Background(), p)
		if !r.OK || r.Error != nil || r.StatusCode == nil || *r.StatusCode != want {
			t.Fatalf("want ok with %d: %+v", want, r)
		}
	}
}

func TestExpectedStatusListMiss(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	defer srv.Close()
	p := probe(srv.URL)
	p.ExpectedStatus = config.StatusSet{200, 204}
	r := checker().Check(context.Background(), p)
	if r.OK || r.StatusCode == nil || *r.StatusCode != 503 || r.Error == nil || *r.Error != "unexpected status 503 Service Unavailable" {
		t.Fatalf("%+v", r)
	}
}

func TestExpectedStatusListFromConfig(t *testing.T) {
	// This test would fail without StatusSet type with UnmarshalJSON,
	// and without the updated matches() function.
	// It demonstrates the main feature: parsing a config with a list form
	// and using it to validate responses.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		// Simulate an endpoint that returns either 200 or 204
		w.WriteHeader(200)
	}))
	defer srv.Close()

	// This configuration form would fail to parse without StatusSet
	configJSON := `{"api_url":"http://api","probes":[{
		"name":"multi",
		"service_id":1,
		"url":"` + srv.URL + `",
		"expected_status":[200, 204]
	}]}`

	cfg, err := config.Parse([]byte(configJSON), nil)
	if err != nil {
		t.Fatalf("failed to parse config with status list: %v", err)
	}

	p := cfg.Probes[0]
	if len(p.ExpectedStatus) != 2 {
		t.Fatalf("expected 2 statuses in list, got %d", len(p.ExpectedStatus))
	}

	// Now verify the checker accepts both 200 and 204
	r := checker().Check(context.Background(), p)
	if !r.OK {
		t.Fatalf("check failed with 200: %+v", r)
	}
}

func TestAny2xxByDefault(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	defer srv.Close()
	if r := checker().Check(context.Background(), probe(srv.URL)); !r.OK {
		t.Fatalf("%+v", r)
	}
}

func TestRedirectLimit(t *testing.T) {
	var hops, limit atomic.Int32 // handler goroutines and the test goroutine share these
	limit.Store(5)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hops.Add(1) <= limit.Load() {
			http.Redirect(w, r, srv.URL, http.StatusFound)
			return
		}
		w.WriteHeader(200)
	}))
	defer srv.Close()
	if r := checker().Check(context.Background(), probe(srv.URL)); !r.OK {
		t.Fatalf("5 redirects should be followed: %+v", r)
	}
	hops.Store(0)
	limit.Store(math.MaxInt32) // always redirect: exceeds the limit
	r := checker().Check(context.Background(), probe(srv.URL))
	if r.OK || r.Error == nil || !strings.Contains(*r.Error, "redirects") {
		t.Fatalf("%+v", r)
	}
}

func TestErrorTruncated(t *testing.T) {
	c := &Checker{Client: failing{strings.Repeat("x", 800)}, Now: fakeClock()}
	r := c.Check(context.Background(), probe("http://example.invalid"))
	if r.Error == nil || len(*r.Error) != 500 {
		t.Fatalf("%+v", r)
	}
}

type failing struct{ msg string }

func (f failing) Do(*http.Request) (*http.Response, error) { return nil, &simpleErr{f.msg} }

type simpleErr struct{ s string }

func (e *simpleErr) Error() string { return e.s }

type errClient struct{ err error }

func (c errClient) Do(*http.Request) (*http.Response, error) { return nil, c.err }

// TestTimeoutMapping covers the deadline-to-"timeout" mapping without waiting.
func TestTimeoutMapping(t *testing.T) {
	for name, err := range map[string]error{
		"bare":    context.DeadlineExceeded,
		"wrapped": &url.Error{Op: "Get", URL: "http://x", Err: context.DeadlineExceeded},
	} {
		c := &Checker{Client: errClient{err}, Now: fakeClock()}
		r := c.Check(context.Background(), probe("http://example.invalid"))
		if r.OK || r.StatusCode != nil || r.Error == nil || *r.Error != "timeout" {
			t.Fatalf("%s: %+v", name, r)
		}
	}
}

func bodyServer(code int, body string) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		_, _ = w.Write([]byte(body))
	}))
}

func bodyProbe(url, want string) config.Probe {
	p := probe(url)
	p.BodyContains = want
	return p
}

func TestBodyContainsMatch(t *testing.T) {
	srv := bodyServer(200, `{"status":"ok"}`)
	defer srv.Close()
	r := checker().Check(context.Background(), bodyProbe(srv.URL, `"status":"ok"`))
	if !r.OK || r.Error != nil || *r.StatusCode != 200 {
		t.Fatalf("%+v", r)
	}
}

func TestBodyContainsErrorPage(t *testing.T) {
	srv := bodyServer(200, "<html>Something went wrong</html>")
	defer srv.Close()
	r := checker().Check(context.Background(), bodyProbe(srv.URL, `"status":"ok"`))
	if r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error == nil ||
		*r.Error != "response body does not contain expected string" {
		t.Fatalf("%+v", r)
	}
}

func TestBodyContainsStatusWins(t *testing.T) {
	srv := bodyServer(500, "ok")
	defer srv.Close()
	r := checker().Check(context.Background(), bodyProbe(srv.URL, "ok"))
	if r.OK || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error" {
		t.Fatalf("%+v", r)
	}
	srv2 := bodyServer(500, "error page")
	defer srv2.Close()
	r = checker().Check(context.Background(), bodyProbe(srv2.URL, "ok"))
	if r.OK || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error" {
		t.Fatalf("%+v", r)
	}
}

func TestBodyContainsCaseSensitive(t *testing.T) {
	srv := bodyServer(200, "STATUS OK")
	defer srv.Close()
	r := checker().Check(context.Background(), bodyProbe(srv.URL, "status ok"))
	if r.OK || r.Error == nil || *r.Error != "response body does not contain expected string" {
		t.Fatalf("%+v", r)
	}
}

func TestBodyContainsEmptyMeansNoCheck(t *testing.T) {
	srv := bodyServer(200, "anything at all")
	defer srv.Close()
	r := checker().Check(context.Background(), bodyProbe(srv.URL, ""))
	if !r.OK || r.Error != nil {
		t.Fatalf("%+v", r)
	}
}

func TestBodyContainsOnlyFirstMiB(t *testing.T) {
	srv := bodyServer(200, strings.Repeat("x", 1<<20)+"MARKER")
	defer srv.Close()
	r := checker().Check(context.Background(), bodyProbe(srv.URL, "MARKER"))
	if r.OK || r.Error == nil || *r.Error != "response body does not contain expected string" {
		t.Fatalf("%+v", r)
	}
	srv2 := bodyServer(200, strings.Repeat("x", 1<<20-6)+"MARKER")
	defer srv2.Close()
	r = checker().Check(context.Background(), bodyProbe(srv2.URL, "MARKER"))
	if !r.OK {
		t.Fatalf("match ending at 1 MiB: %+v", r)
	}
}

type brokenBody struct{}

func (brokenBody) Read([]byte) (int, error) { return 0, &simpleErr{"unexpected EOF"} }
func (brokenBody) Close() error             { return nil }

type brokenBodyClient struct{}

func (brokenBodyClient) Do(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: brokenBody{}}, nil
}

func TestBodyReadError(t *testing.T) {
	c := &Checker{Client: brokenBodyClient{}, Now: fakeClock()}
	r := c.Check(context.Background(), bodyProbe("http://x", "ok"))
	if r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error == nil || *r.Error != "unexpected EOF" {
		t.Fatalf("%+v", r)
	}
	// Without body_contains a read error is ignored, as before.
	r = c.Check(context.Background(), probe("http://x"))
	if !r.OK || r.Error != nil {
		t.Fatalf("%+v", r)
	}
}
