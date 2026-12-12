package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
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
	client := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(400) }))
	defer client.Close()
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	env := func(u string) func(string) string {
		return func(k string) string {
			if k == "TIDEPOOL_API_URL" {
				return u
			}
			return ""
		}
	}
	if c := run([]string{"-once", "-config", cfg}, env(api.URL), io.Discard); c != 0 {
		t.Fatalf("ok run: %d", c)
	}
	if c := run([]string{"-once", "-config", cfg}, env(bad.URL), io.Discard); c != 1 {
		t.Fatalf("5xx run: %d", c)
	}
	if c := run([]string{"-once", "-config", cfg}, env(client.URL), io.Discard); c != 0 {
		t.Fatalf("4xx run: %d", c)
	}
	if c := run([]string{"-once", "-config", writeCfg(t, `{}`)}, env(""), io.Discard); c != 2 {
		t.Fatalf("bad config: %d", c)
	}
	if c := run([]string{"-once"}, env(""), io.Discard); c != 2 {
		t.Fatalf("no config: %d", c)
	}
}

func TestJSONFlag(t *testing.T) {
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
	for _, tc := range []struct {
		name string
		args []string
		api  string
		code int
		line bool
	}{
		{"ok", []string{"-once", "--json"}, api.URL, 0, true},
		{"report fails", []string{"-once", "-json"}, bad.URL, 1, true},
		{"off", []string{"-once"}, api.URL, 0, false},
	} {
		var out bytes.Buffer
		if c := run(append(tc.args, "-config", cfg), env(tc.api), &out); c != tc.code {
			t.Fatalf("%s: exit %d, want %d", tc.name, c, tc.code)
		}
		if !tc.line {
			if out.Len() != 0 {
				t.Fatalf("%s: stdout %q, want empty", tc.name, out.String())
			}
			continue
		}
		lines := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
		var m map[string]any
		if len(lines) != 1 || json.Unmarshal([]byte(lines[0]), &m) != nil || m["probe"] != "a" {
			t.Fatalf("%s: stdout %q", tc.name, out.String())
		}
	}
	if c := run([]string{"-bogus"}, env(""), io.Discard); c != 2 {
		t.Fatalf("bad flag: %d", c)
	}
}

func TestBodyContainsConfig(t *testing.T) {
	// The target answers 200 with an error page; only body_contains catches it.
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "<h1>Something went wrong</h1>")
	}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[
		{"name":"a","service_id":1,"url":"`+target.URL+`","body_contains":"Welcome"}]}`)
	var out bytes.Buffer
	if c := run([]string{"-once", "-json", "-retries", "0", "-config", cfg}, func(string) string { return "" }, &out); c != 0 {
		t.Fatalf("exit %d, stdout %q", c, out.String())
	}
	var m map[string]any
	if err := json.Unmarshal(out.Bytes(), &m); err != nil {
		t.Fatalf("stdout %q: %v", out.String(), err)
	}
	if m["ok"] != false || m["status_code"] != float64(200) ||
		m["error"] != "response body does not contain expected string" {
		t.Fatalf("result %v", m)
	}
}

func TestEnvJSONConfig(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	js := `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + target.URL + `"}]}`
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	// ECS shape: JSON plus a PROBE_CONFIG path that does not exist.
	if c := run([]string{"-once"}, mk(map[string]string{"PROBE_CONFIG_JSON": js, "PROBE_CONFIG": "/nonexistent/config.json"}), io.Discard); c != 0 {
		t.Fatalf("env json: %d", c)
	}
	if c := run([]string{"-once"}, mk(map[string]string{"PROBE_CONFIG_JSON": "{"}), io.Discard); c != 2 {
		t.Fatalf("bad env json: %d", c)
	}
	if c := run([]string{"-once"}, mk(map[string]string{"PROBE_CONFIG_JSON": "  "}), io.Discard); c != 2 {
		t.Fatalf("blank env json: %d", c)
	}
}

func TestRetryFlags(t *testing.T) {
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"http://127.0.0.1:1"}]}`)
	for _, a := range [][]string{{"-retries", "-1"}, {"-retry-base", "0"}, {"-retry-base", "-1s"}} {
		args := append([]string{"-once", "-config", cfg}, a...)
		if c := run(args, func(string) string { return "" }, io.Discard); c != 2 {
			t.Fatalf("%v: exit %d", a, c)
		}
	}
	// defaults are accepted
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	ok := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+api.URL+`"}]}`)
	if c := run([]string{"-once", "-config", ok}, func(string) string { return "" }, io.Discard); c != 0 {
		t.Fatalf("defaults: exit %d", c)
	}
}

func TestSIGHUPReloadsFile(t *testing.T) {
	hits := make(chan string, 100)
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { hits <- r.URL.Path }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	mk := func(path string) string {
		return `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + target.URL + path + `"}]}`
	}
	cfg := writeCfg(t, mk("/one"))
	done := make(chan int)
	go func() { done <- run([]string{"-config", cfg}, func(string) string { return "" }, io.Discard) }()
	wait := func(want string) {
		t.Helper()
		select {
		case got := <-hits:
			if got != want {
				t.Fatalf("hit %s, want %s", got, want)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("no hit for %s", want)
		}
	}
	wait("/one")
	p, _ := os.FindProcess(os.Getpid())
	if err := os.WriteFile(cfg, []byte(mk("/two")), 0o600); err != nil {
		t.Fatal(err)
	}
	p.Signal(syscall.SIGHUP)
	wait("/two")
	// An invalid file keeps the process (and old config) running.
	os.WriteFile(cfg, []byte("{"), 0o600)
	p.Signal(syscall.SIGHUP)
	time.Sleep(200 * time.Millisecond)
	select {
	case c := <-done:
		t.Fatalf("exited with %d after bad reload", c)
	default:
	}
	p.Signal(syscall.SIGTERM)
	select {
	case c := <-done:
		if c != 0 {
			t.Fatalf("exit %d", c)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("did not stop")
	}
}

func TestSIGHUPIgnoredForEnvJSON(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	js := `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + target.URL + `"}]}`
	done := make(chan int)
	go func() {
		done <- run(nil, func(k string) string {
			if k == "PROBE_CONFIG_JSON" {
				return js
			}
			return ""
		}, io.Discard)
	}()
	time.Sleep(300 * time.Millisecond)
	p, _ := os.FindProcess(os.Getpid())
	p.Signal(syscall.SIGHUP)
	time.Sleep(200 * time.Millisecond)
	select {
	case c := <-done:
		t.Fatalf("exited with %d on SIGHUP", c)
	default:
	}
	p.Signal(syscall.SIGTERM)
	if c := <-done; c != 0 {
		t.Fatalf("exit %d", c)
	}
}

// captureStderr runs f with os.Stderr redirected to a file and returns what
// was written. run builds its logger on os.Stderr, so this sees its log lines.
func captureStderr(t *testing.T, f func()) string {
	t.Helper()
	tmp, err := os.CreateTemp(t.TempDir(), "stderr")
	if err != nil {
		t.Fatal(err)
	}
	defer tmp.Close()
	orig := os.Stderr
	os.Stderr = tmp
	defer func() { os.Stderr = orig }()
	f()
	b, err := os.ReadFile(tmp.Name())
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestDuplicateURLWarning(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	dup := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`/h"},{"name":"b","service_id":1,"url":"`+target.URL+`/h/"}]}`)
	ok := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`/h"},{"name":"b","service_id":2,"url":"`+target.URL+`/h"}]}`)
	noenv := func(string) string { return "" }

	var code int
	out := captureStderr(t, func() { code = run([]string{"-once", "-config", dup}, noenv, io.Discard) })
	if code != 0 {
		t.Fatalf("dup config: exit %d", code)
	}
	if strings.Count(out, "duplicate probe url") != 1 || !strings.Contains(out, "probe=a duplicate=b service_id=1") {
		t.Fatalf("stderr: %s", out)
	}
	out = captureStderr(t, func() { code = run([]string{"-once", "-config", ok}, noenv, io.Discard) })
	if code != 0 || strings.Contains(out, "duplicate probe url") {
		t.Fatalf("ok config: exit %d, stderr: %s", code, out)
	}
}
