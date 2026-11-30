package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func writeCfg(t *testing.T, s string) string {
	p := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestExitCodes(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	defer bad.Close()
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	env := func(u string) func(string) string {
		return func(k string) string {
			if k == "TIDEPOOL_API_URL" {
				return u
			}
			return ""
		}
	}
	if c := run([]string{"-once", "-config", cfg}, env(api.URL)); c != 0 {
		t.Fatalf("ok run: %d", c)
	}
	if c := run([]string{"-once", "-config", cfg}, env(bad.URL)); c != 1 {
		t.Fatalf("5xx run: %d", c)
	}
	if c := run([]string{"-once", "-config", writeCfg(t, `{}`)}, env("")); c != 2 {
		t.Fatalf("bad config: %d", c)
	}
	if c := run([]string{"-once"}, env("")); c != 2 {
		t.Fatalf("no config: %d", c)
	}
}
