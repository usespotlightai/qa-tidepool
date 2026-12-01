package check

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
)

func checker() *Checker { return &Checker{Client: NewClient(), Now: time.Now} }

func probe(url string) config.Probe {
	return config.Probe{Name: "p", ServiceID: 3, URL: url, TimeoutSeconds: 5}
}

func TestUp(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer srv.Close()
	r := checker().Check(context.Background(), probe(srv.URL))
	if !r.OK || r.StatusCode == nil || *r.StatusCode != 200 || r.Error != nil || r.LatencyMS < 0 {
		t.Fatalf("%+v", r)
	}
	if r.Probe != "p" || r.ServiceID != 3 || !strings.HasSuffix(r.CheckedAt, "Z") {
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
	p.ExpectedStatus = 204
	if r := checker().Check(context.Background(), p); r.OK || r.Error == nil {
		t.Fatalf("%+v", r)
	}
	p.ExpectedStatus = 200
	if r := checker().Check(context.Background(), p); !r.OK {
		t.Fatalf("%+v", r)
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
	hops := 0
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hops++
		if hops <= 5 {
			http.Redirect(w, r, srv.URL, http.StatusFound)
			return
		}
		w.WriteHeader(200)
	}))
	defer srv.Close()
	if r := checker().Check(context.Background(), probe(srv.URL)); !r.OK {
		t.Fatalf("5 redirects should be followed: %+v", r)
	}
	hops = -1 // 7 requests redirect: exceeds the limit
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, srv.URL, http.StatusFound)
	})
	r := checker().Check(context.Background(), probe(srv.URL))
	if r.OK || r.Error == nil || !strings.Contains(*r.Error, "redirects") {
		t.Fatalf("%+v", r)
	}
}

func TestErrorTruncated(t *testing.T) {
	c := &Checker{Client: failing{strings.Repeat("x", 800)}, Now: time.Now}
	r := c.Check(context.Background(), probe("http://example.invalid"))
	if r.Error == nil || len(*r.Error) != 500 {
		t.Fatalf("%+v", r)
	}
}

type failing struct{ msg string }

func (f failing) Do(*http.Request) (*http.Response, error) { return nil, &simpleErr{f.msg} }

type simpleErr struct{ s string }

func (e *simpleErr) Error() string { return e.s }

func TestSlowEndpointTimesOut(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		select {
		case <-release:
		case <-time.After(10 * time.Second):
		}
	}))
	defer srv.Close()
	defer close(release)
	c := &Checker{Client: NewClient(), Now: time.Now}
	start := time.Now()
	res := c.Check(context.Background(), config.Probe{Name: "s", ServiceID: 1, URL: srv.URL, TimeoutSeconds: 1})
	if res.OK || res.Error == nil || *res.Error != "timeout" {
		t.Fatalf("want ok=false error=timeout, got %+v", res)
	}
	if el := time.Since(start); el > 5*time.Second {
		t.Fatalf("returned after %v, want about the 1s timeout", el)
	}
}
