package check

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
	"github.com/usespotlightai/qa-tidepool/probe/internal/version"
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
	p.ExpectedStatus = config.Codes(204)
	if r := checker().Check(context.Background(), p); r.OK || r.Error == nil {
		t.Fatalf("%+v", r)
	}
	p.ExpectedStatus = config.Codes(200)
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
	p.ExpectedStatus = config.Codes(200, 204)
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
	p.ExpectedStatus = config.Codes(200, 204)
	r := checker().Check(context.Background(), p)
	if r.OK || r.StatusCode == nil || *r.StatusCode != 503 || r.Error == nil || *r.Error != "unexpected status 503 Service Unavailable (expected 200,204)" {
		t.Fatalf("%+v", r)
	}
}

func TestExpectedStatusListFromConfig(t *testing.T) {
	// Uses only config.Parse and the checker, so it also builds without the
	// list form, and then fails: the parse rejects the list, or a 204 is not
	// matched.
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1)%2 == 1 {
			w.WriteHeader(204)
		} else {
			w.WriteHeader(200)
		}
	}))
	defer srv.Close()
	cfg, err := config.Parse([]byte(`{"api_url":"http://api","probes":[{"name":"multi","service_id":1,"url":"`+srv.URL+`","expected_status":[200, 204]}]}`), nil)
	if err != nil {
		t.Fatalf("parse config with status list: %v", err)
	}
	for _, want := range []int{204, 200} {
		r := checker().Check(context.Background(), cfg.Probes[0])
		if !r.OK || r.StatusCode == nil || *r.StatusCode != want {
			t.Fatalf("want ok with %d: %+v", want, r)
		}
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

func TestUserAgent(t *testing.T) {
	var got atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.Store(r.Header.Get("User-Agent"))
		w.WriteHeader(200)
	}))
	defer srv.Close()
	if r := checker().Check(context.Background(), probe(srv.URL)); !r.OK {
		t.Fatalf("%+v", r)
	}
	if ua, _ := got.Load().(string); ua != version.UserAgent() {
		t.Fatalf("User-Agent = %q, want %q", ua, version.UserAgent())
	}
}

func TestUserAgentFollowsRedirect(t *testing.T) {
	var first, final atomic.Value
	mux := http.NewServeMux()
	mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
		first.Store(r.Header.Get("User-Agent"))
		http.Redirect(w, r, "/final", http.StatusFound)
	})
	mux.HandleFunc("/final", func(w http.ResponseWriter, r *http.Request) {
		final.Store(r.Header.Get("User-Agent"))
		w.WriteHeader(200)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	if r := checker().Check(context.Background(), probe(srv.URL+"/start")); !r.OK {
		t.Fatalf("%+v", r)
	}
	for name, v := range map[string]*atomic.Value{"first": &first, "final": &final} {
		if ua, _ := v.Load().(string); ua != version.UserAgent() {
			t.Fatalf("%s request User-Agent = %q, want %q", name, ua, version.UserAgent())
		}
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

func notProbe(url, forbidden string) config.Probe {
	p := probe(url)
	p.BodyNotContains = forbidden
	return p
}

func methodProbe(url, method string) config.Probe {
	p := probe(url)
	p.Method = method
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
	if r.OK || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error (expected 2xx)" {
		t.Fatalf("%+v", r)
	}
	srv2 := bodyServer(500, "error page")
	defer srv2.Close()
	r = checker().Check(context.Background(), bodyProbe(srv2.URL, "ok"))
	if r.OK || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error (expected 2xx)" {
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

func TestBodyNotContainsForbidden(t *testing.T) {
	srv := bodyServer(200, `{"status":"ok"}`)
	defer srv.Close()
	r := checker().Check(context.Background(), notProbe(srv.URL, `"status":"ok"`))
	if r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error == nil ||
		*r.Error != "response body contains forbidden string" {
		t.Fatalf("%+v", r)
	}
}

func TestBodyNotContainsAllowed(t *testing.T) {
	srv := bodyServer(200, `{"status":"ok"}`)
	defer srv.Close()
	r := checker().Check(context.Background(), notProbe(srv.URL, "error"))
	if !r.OK || r.Error != nil {
		t.Fatalf("%+v", r)
	}
}

func TestBodyNotContainsCaseSensitive(t *testing.T) {
	srv := bodyServer(200, "Maintenance Mode")
	defer srv.Close()
	r := checker().Check(context.Background(), notProbe(srv.URL, "maintenance mode"))
	if !r.OK || r.Error != nil {
		t.Fatalf("%+v", r)
	}
}

func TestBodyNotContainsStatusWins(t *testing.T) {
	srv := bodyServer(500, "ok")
	defer srv.Close()
	r := checker().Check(context.Background(), notProbe(srv.URL, "ok"))
	if r.OK || r.Error == nil || *r.Error != "unexpected status 500 Internal Server Error (expected 2xx)" {
		t.Fatalf("%+v", r)
	}
}

func TestBodyNotContainsEmptyMeansNoCheck(t *testing.T) {
	srv := bodyServer(200, "anything at all")
	defer srv.Close()
	r := checker().Check(context.Background(), notProbe(srv.URL, ""))
	if !r.OK || r.Error != nil {
		t.Fatalf("%+v", r)
	}
}

func TestBodyNotContainsOnlyFirstMiB(t *testing.T) {
	srv := bodyServer(200, strings.Repeat("x", 1<<20)+"MARKER")
	defer srv.Close()
	r := checker().Check(context.Background(), notProbe(srv.URL, "MARKER"))
	if !r.OK {
		t.Fatalf("string after 1 MiB should be ignored: %+v", r)
	}
	srv2 := bodyServer(200, strings.Repeat("x", 1<<20-6)+"MARKER")
	defer srv2.Close()
	r = checker().Check(context.Background(), notProbe(srv2.URL, "MARKER"))
	if r.OK || r.Error == nil || *r.Error != "response body contains forbidden string" {
		t.Fatalf("match ending at 1 MiB: %+v", r)
	}
}

func TestBodyNotContainsReadError(t *testing.T) {
	c := &Checker{Client: brokenBodyClient{}, Now: fakeClock()}
	r := c.Check(context.Background(), notProbe("http://x", "error"))
	if r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error == nil || *r.Error != "unexpected EOF" {
		t.Fatalf("%+v", r)
	}
}

func TestBodyNotContainsWithBodyContains(t *testing.T) {
	srv := bodyServer(200, "ok error")
	defer srv.Close()
	p := probe(srv.URL)
	p.BodyContains = "ok"
	p.BodyNotContains = "error"
	r := checker().Check(context.Background(), p)
	if r.OK || r.Error == nil || *r.Error != "response body contains forbidden string" {
		t.Fatalf("both set, forbidden checked second: %+v", r)
	}
	srv2 := bodyServer(200, "ok")
	defer srv2.Close()
	p2 := probe(srv2.URL)
	p2.BodyContains = "ok"
	p2.BodyNotContains = "error"
	r = checker().Check(context.Background(), p2)
	if !r.OK || r.Error != nil {
		t.Fatalf("both set, neither present: %+v", r)
	}
}

func TestHeadRequest(t *testing.T) {
	var method atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method.Store(r.Method)
		w.WriteHeader(200)
	}))
	defer srv.Close()
	r := checker().Check(context.Background(), methodProbe(srv.URL, "HEAD"))
	if !r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error != nil {
		t.Fatalf("%+v", r)
	}
	if m, _ := method.Load().(string); m != "HEAD" {
		t.Fatalf("method = %q, want HEAD", m)
	}
}

func TestHeadRequestDefaultGET(t *testing.T) {
	var method atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method.Store(r.Method)
		w.WriteHeader(200)
	}))
	defer srv.Close()
	r := checker().Check(context.Background(), probe(srv.URL))
	if !r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error != nil {
		t.Fatalf("%+v", r)
	}
	if m, _ := method.Load().(string); m != "GET" {
		t.Fatalf("method = %q, want GET", m)
	}
}

func TestHeadWith500(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer srv.Close()
	r := checker().Check(context.Background(), methodProbe(srv.URL, "HEAD"))
	if r.OK || *r.StatusCode != 500 || r.Error == nil || !strings.HasPrefix(*r.Error, "unexpected status 500") {
		t.Fatalf("%+v", r)
	}
}

func TestHeadFollowsRedirect(t *testing.T) {
	var methods []string
	var mu sync.Mutex
	mux := http.NewServeMux()
	mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		methods = append(methods, r.Method)
		mu.Unlock()
		http.Redirect(w, r, "/final", http.StatusFound)
	})
	mux.HandleFunc("/final", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		methods = append(methods, r.Method)
		mu.Unlock()
		w.WriteHeader(200)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	r := checker().Check(context.Background(), methodProbe(srv.URL+"/start", "HEAD"))
	if !r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error != nil {
		t.Fatalf("%+v", r)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(methods) != 2 || methods[0] != "HEAD" || methods[1] != "HEAD" {
		t.Fatalf("methods = %v, want [HEAD HEAD]", methods)
	}
}

func TestHeaders(t *testing.T) {
	var gotHost, gotUA, gotTok string
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		gotHost, gotUA, gotTok = r.Host, r.Header.Get("User-Agent"), r.Header.Get("X-Token")
		if gotTok != "s3" {
			w.WriteHeader(401)
		}
	}))
	defer srv.Close()
	p := probe(srv.URL)
	if r := checker().Check(context.Background(), p); r.OK || *r.StatusCode != 401 {
		t.Fatalf("no token: %+v", r)
	}
	p.Headers = map[string]string{"X-Token": "s3", "host": "vhost.example"}
	if r := checker().Check(context.Background(), p); !r.OK {
		t.Fatalf("%+v", r)
	}
	if gotHost != "vhost.example" || gotUA != version.UserAgent() {
		t.Fatalf("host %q ua %q", gotHost, gotUA)
	}
	// retries resend the headers
	n.Store(0)
	p.Headers["X-Token"] = "wrong"
	c := &Checker{Client: NewClient(), Now: fakeClock(), Retries: 2, Sleep: func(context.Context, time.Duration) error { return nil }}
	c.CheckWithRetry(context.Background(), p)
	if n.Load() != 3 || gotTok != "wrong" {
		t.Fatalf("attempts %d tok %q", n.Load(), gotTok)
	}
}

func TestHeadersRedirect(t *testing.T) {
	var other atomic.Value
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		other.Store(r.Header.Get("X-Token") + "|" + r.Host)
	}))
	defer target.Close()
	var same string
	var origin *httptest.Server
	origin = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cross":
			http.Redirect(w, r, target.URL, 302)
		case "/same":
			http.Redirect(w, r, "/final", 302)
		default:
			same = r.Header.Get("X-Token")
		}
	}))
	defer origin.Close()
	p := probe(origin.URL + "/cross")
	p.Headers = map[string]string{"X-Token": "s3", "Host": "vhost.example"}
	if r := checker().Check(context.Background(), p); !r.OK {
		t.Fatalf("%+v", r)
	}
	if got := other.Load(); got != "|"+strings.TrimPrefix(target.URL, "http://") {
		t.Fatalf("cross-host redirect got %q", got)
	}
	p.URL = origin.URL + "/same"
	if r := checker().Check(context.Background(), p); !r.OK || same != "s3" {
		t.Fatalf("same-host: %+v token %q", r, same)
	}
}

func TestExpectedStatusRangeFromConfig(t *testing.T) {
	var code atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(int(code.Load())) }))
	defer srv.Close()
	cfg, err := config.Parse([]byte(`{"api_url":"http://api","probes":[{"name":"r","service_id":1,"url":"`+srv.URL+`","expected_status":[404, "5xx"]}]}`), nil)
	if err != nil {
		t.Fatalf("parse config with status range: %v", err)
	}
	for _, c := range []int32{404, 500, 503, 599} {
		code.Store(c)
		if r := checker().Check(context.Background(), cfg.Probes[0]); !r.OK || r.StatusCode == nil || *r.StatusCode != int(c) {
			t.Fatalf("want ok with %d: %+v", c, r)
		}
	}
	code.Store(200)
	r := checker().Check(context.Background(), cfg.Probes[0])
	if r.OK || r.Error == nil || *r.Error != "unexpected status 200 OK (expected 404,5xx)" {
		t.Fatalf("%+v", r)
	}
}

func TestExpectedStatusRangeBounds(t *testing.T) {
	var code atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(int(code.Load())) }))
	defer srv.Close()
	for _, status := range []string{`"2xx"`, `"200-299"`} {
		cfg, err := config.Parse([]byte(`{"api_url":"http://api","probes":[{"name":"r","service_id":1,"url":"`+srv.URL+`","expected_status":`+status+`,"max_redirects":0}]}`), nil)
		if err != nil {
			t.Fatal(err)
		}
		for c, want := range map[int32]bool{200: true, 299: true, 300: false, 404: false} {
			code.Store(c)
			if r := checker().Check(context.Background(), cfg.Probes[0]); r.OK != want {
				t.Fatalf("%s with %d: ok=%v, want %v: %+v", status, c, r.OK, want, r)
			}
		}
	}
}

func TestMaxRedirects(t *testing.T) {
	ip := func(n int) *int { return &n }
	cases := []struct {
		name     string
		max      *int
		redirs   int32 // redirects the server issues before a 200
		method   string
		expected config.StatusSet
		wantOK   bool
		wantErr  string
	}{
		{"unset follows 5", nil, 5, "", nil, true, ""},
		{"unset fails at 6", nil, 6, "", nil, false, "stopped after 5 redirects"},
		{"0 fails on one redirect", ip(0), 1, "", nil, false, "redirect not followed (max_redirects is 0)"},
		{"0 passes a plain 200", ip(0), 0, "", nil, true, ""},
		{"2 follows 2", ip(2), 2, "", nil, true, ""},
		{"2 fails at 3", ip(2), 3, "", nil, false, "stopped after 2 redirects"},
		{"0 with expected 302 still fails", ip(0), 1, "", config.Codes(302), false, "redirect not followed"},
		{"HEAD honours the limit", ip(0), 1, "HEAD", nil, false, "redirect not followed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var hops atomic.Int32
			var srv *httptest.Server
			srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if hops.Add(1) <= tc.redirs {
					http.Redirect(w, r, srv.URL, http.StatusFound)
					return
				}
				w.WriteHeader(200)
			}))
			defer srv.Close()
			p := probe(srv.URL)
			p.MaxRedirects, p.Method, p.ExpectedStatus = tc.max, tc.method, tc.expected
			r := checker().Check(context.Background(), p)
			if r.OK != tc.wantOK {
				t.Fatalf("%+v", r)
			}
			if tc.wantErr != "" && (r.Error == nil || !strings.Contains(*r.Error, tc.wantErr)) {
				t.Fatalf("want error %q: %+v", tc.wantErr, r)
			}
			if !tc.wantOK && r.StatusCode != nil {
				t.Fatalf("status_code should be nil: %+v", r)
			}
		})
	}
}

func TestTLSAndDNSMapping(t *testing.T) {
	wrap := func(err error) error { return &url.Error{Op: "Get", URL: "https://x", Err: err} }
	cases := []struct {
		name string
		err  error
		want string
	}{
		{"dns not found", &net.DNSError{Err: "no such host", Name: "x", IsNotFound: true}, "dns: no such host"},
		{"dns timeout", &net.DNSError{Err: "i/o timeout", Name: "x", IsTimeout: true}, "dns: timeout"},
		{"dns other", &net.DNSError{Err: "server misbehaving", Name: "x"}, "dns: lookup failed"},
		{"expired", x509.CertificateInvalidError{Reason: x509.Expired}, "tls: certificate expired"},
		{"invalid", x509.CertificateInvalidError{Reason: x509.NotAuthorizedToSign}, "tls: certificate invalid"},
		{"unknown ca", x509.UnknownAuthorityError{}, "tls: unknown certificate authority"},
		{"hostname", x509.HostnameError{Host: "x", Certificate: &x509.Certificate{}}, "tls: hostname mismatch"},
		{"verification wrapper", &tls.CertificateVerificationError{Err: x509.CertificateInvalidError{Reason: x509.Expired}}, "tls: certificate expired"},
		{"record header", tls.RecordHeaderError{Msg: "first record does not look like a TLS handshake"}, "tls: not a TLS server"},
		{"connection reset", &net.OpError{Op: "read", Net: "tcp", Err: os.NewSyscallError("read", syscall.ECONNRESET)}, "connection reset"},
		{"host unreachable", &net.OpError{Op: "dial", Net: "tcp", Err: os.NewSyscallError("connect", syscall.EHOSTUNREACH)}, "host unreachable"},
		{"network unreachable", &net.OpError{Op: "dial", Net: "tcp", Err: os.NewSyscallError("connect", syscall.ENETUNREACH)}, "network unreachable"},
	}
	for _, tc := range cases {
		c := &Checker{Client: errClient{wrap(tc.err)}, Now: fakeClock()}
		r := c.Check(context.Background(), probe("https://x"))
		if r.Error == nil || *r.Error != tc.want {
			t.Fatalf("%s: %+v", tc.name, r.Error)
		}
		if tc.want != tc.err.Error() && r.ErrorDetail != wrap(tc.err).Error() {
			t.Fatalf("%s: detail %q", tc.name, r.ErrorDetail)
		}
	}
}

func TestTLSUnknownAuthorityEndToEnd(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv.Close()
	c := &Checker{Client: NewClient(), Now: fakeClock()}
	r := c.Check(context.Background(), probe(srv.URL))
	if r.Error == nil || *r.Error != "tls: unknown certificate authority" {
		t.Fatalf("%+v", r.Error)
	}
	if !strings.Contains(r.ErrorDetail, "x509:") {
		t.Fatalf("detail: %q", r.ErrorDetail)
	}
	b, _ := json.Marshal(r)
	if strings.Contains(string(b), "x509") || strings.Contains(strings.ToLower(string(b)), "detail") {
		t.Fatalf("detail leaked into JSON: %s", b)
	}
}

// certChecker trusts the TLS test server and sets the clock so its leaf
// certificate expires `left` from now.
func certChecker(t *testing.T, srv *httptest.Server, left time.Duration) *Checker {
	t.Helper()
	notAfter := srv.Certificate().NotAfter
	return &Checker{Client: srv.Client(), Now: func() time.Time { return notAfter.Add(-left) }}
}

func TestMinCertDays(t *testing.T) {
	status := 200
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }))
	defer srv.Close()
	day := 24 * time.Hour
	for name, tc := range map[string]struct {
		left   time.Duration
		min    *int
		method string
		status int
		want   string
	}{
		"expiring":      {10*day + time.Hour, ptr(30), "", 200, "tls: certificate expires in 10 days"},
		"floor":         {10*day - time.Hour, ptr(30), "", 200, "tls: certificate expires in 9 days"},
		"enough":        {10 * day, ptr(5), "", 200, ""},
		"hours":         {3 * time.Hour, ptr(1), "", 200, "tls: certificate expires in 0 days"},
		"boundary":      {5 * day, ptr(5), "", 200, ""},
		"expired":       {-2 * day, ptr(1), "", 200, "tls: certificate expires in 0 days"},
		"no setting":    {time.Hour, nil, "", 200, ""},
		"bad status":    {day, ptr(30), "", 500, "tls: certificate expires in 1 days"},
		"head":          {day, ptr(30), "HEAD", 200, "tls: certificate expires in 1 days"},
		"head ok":       {40 * day, ptr(30), "HEAD", 200, ""},
		"bad status ok": {40 * day, ptr(30), "", 500, "unexpected status 500 Internal Server Error (expected 2xx)"},
	} {
		status = tc.status
		p := probe(srv.URL)
		p.MinCertDays = tc.min
		p.Method = tc.method
		r := certChecker(t, srv, tc.left).Check(context.Background(), p)
		if tc.want == "" {
			if !r.OK || r.Error != nil {
				t.Errorf("%s: %+v", name, r)
			}
		} else if r.OK || r.Error == nil || *r.Error != tc.want {
			t.Errorf("%s: ok=%v err=%v want %q", name, r.OK, r.Error, tc.want)
		}
	}
}

func TestMinCertDaysPlainHTTPUnaffected(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer srv.Close()
	p := probe(srv.URL)
	p.MinCertDays = ptr(30)
	if r := checker().Check(context.Background(), p); !r.OK {
		t.Fatalf("%+v", r)
	}
}
