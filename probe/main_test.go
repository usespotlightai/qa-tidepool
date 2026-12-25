package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
	"github.com/usespotlightai/qa-tidepool/probe/internal/version"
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

func TestFailOnDown(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer up.Close()
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer down.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	env := func(k string) string {
		if k == "TIDEPOOL_API_URL" {
			return api.URL
		}
		return ""
	}
	probe := func(n, u string) string { return `{"name":"` + n + `","service_id":1,"url":"` + u + `"}` }
	mk := func(ps ...string) string {
		return writeCfg(t, `{"api_url":"http://unused","probes":[`+strings.Join(ps, ",")+`]}`)
	}
	for _, tc := range []struct {
		name string
		args []string
		cfg  string
		code int
	}{
		{"down with flag", []string{"-once", "-fail-on-down", "-retries", "0"}, mk(probe("a", down.URL)), 1},
		{"down without flag", []string{"-once", "-retries", "0"}, mk(probe("a", down.URL)), 0},
		{"all up with flag", []string{"-once", "-fail-on-down", "-retries", "0"}, mk(probe("a", up.URL)), 0},
		{"mixed with flag", []string{"-once", "-fail-on-down", "-retries", "0"}, mk(probe("a", up.URL), probe("b", down.URL)), 1},
		{"bad config with flag", []string{"-once", "-fail-on-down"}, writeCfg(t, `{}`), 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if c := run(append(tc.args, "-config", tc.cfg), env, io.Discard); c != tc.code {
				t.Fatalf("exit %d, want %d", c, tc.code)
			}
		})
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

func TestBodyNotContainsConfig(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "Maintenance mode")
	}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[
		{"name":"a","service_id":1,"url":"`+target.URL+`","body_not_contains":"Maintenance mode"}]}`)
	var out bytes.Buffer
	if c := run([]string{"-once", "-json", "-retries", "0", "-config", cfg}, func(string) string { return "" }, &out); c != 0 {
		t.Fatalf("exit %d, stdout %q", c, out.String())
	}
	var m map[string]any
	if err := json.Unmarshal(out.Bytes(), &m); err != nil {
		t.Fatalf("stdout %q: %v", out.String(), err)
	}
	if m["ok"] != false || m["status_code"] != float64(200) ||
		m["error"] != "response body contains forbidden string" {
		t.Fatalf("result %v", m)
	}
}

func TestBodyNotContainsValidationHeadError(t *testing.T) {
	cfg := writeCfg(t, `{"api_url":"http://api","probes":[
		{"name":"a","service_id":1,"url":"http://x","method":"HEAD","body_not_contains":"error"}]}`)
	if c := run([]string{"-validate", "-config", cfg}, func(string) string { return "" }, io.Discard); c != 2 {
		t.Fatalf("HEAD + body_not_contains should fail validation, exit %d", c)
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
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name string
		cfg  string
		args []string
		env  map[string]string
		code int
	}{
		{"env retries negative", cfg, nil, map[string]string{"PROBE_RETRIES": "-1"}, 2},
		{"env retries not a number", cfg, nil, map[string]string{"PROBE_RETRIES": "abc"}, 2},
		{"env base zero", cfg, nil, map[string]string{"PROBE_RETRY_BASE": "0"}, 2},
		{"env base negative", cfg, nil, map[string]string{"PROBE_RETRY_BASE": "-1s"}, 2},
		{"env base not a duration", cfg, nil, map[string]string{"PROBE_RETRY_BASE": "abc"}, 2},
		{"env valid", ok, nil, map[string]string{"PROBE_RETRIES": "0", "PROBE_RETRY_BASE": "50ms"}, 0},
		{"env blank", ok, nil, map[string]string{"PROBE_RETRIES": " ", "PROBE_RETRY_BASE": "\t"}, 0},
		{"flag beats bad env", ok, []string{"-retries", "1", "-retry-base", "10ms"}, map[string]string{"PROBE_RETRIES": "abc", "PROBE_RETRY_BASE": "-1s"}, 0},
		{"bad retries flag beats env", cfg, []string{"-retries", "-1"}, map[string]string{"PROBE_RETRIES": "1"}, 2},
		{"bad base flag beats env", cfg, []string{"-retry-base", "0"}, map[string]string{"PROBE_RETRY_BASE": "10ms"}, 2},
	} {
		args := append([]string{"-once", "-config", tc.cfg}, tc.args...)
		if c := run(args, mk(tc.env), io.Discard); c != tc.code {
			t.Fatalf("%s: exit %d, want %d", tc.name, c, tc.code)
		}
	}
}

// TestRetryEnvApplied checks that run uses the env values, not just accepts
// them: a target that always fails is hit 1+retries times per -once cycle.
// Only hits on the probe's own path count: a fresh localhost listener can get
// a stray GET / from outside the test.
func TestRetryEnvApplied(t *testing.T) {
	var hits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/retry-target" {
			hits.Add(1)
		}
		w.WriteHeader(503)
	}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`/retry-target"}]}`)
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name string
		args []string
		env  map[string]string
		hits int32
	}{
		{"env disables retries", nil, map[string]string{"PROBE_RETRIES": "0"}, 1},
		{"env raises retries", nil, map[string]string{"PROBE_RETRIES": "4", "PROBE_RETRY_BASE": "1ms"}, 5},
		{"flag beats env", []string{"-retries", "1"}, map[string]string{"PROBE_RETRIES": "4", "PROBE_RETRY_BASE": "1ms"}, 2},
	} {
		hits.Store(0)
		if c := run(append([]string{"-once", "-config", cfg}, tc.args...), mk(tc.env), io.Discard); c != 0 {
			t.Fatalf("%s: exit %d", tc.name, c)
		}
		if got := hits.Load(); got != tc.hits {
			t.Fatalf("%s: %d attempts, want %d", tc.name, got, tc.hits)
		}
	}
}

// TestRetryEnvLogged checks that the probe started line shows the effective
// retry settings taken from env.
func TestReportTimeoutFlags(t *testing.T) {
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"http://127.0.0.1:1"}]}`)
	for _, a := range [][]string{{"-report-timeout", "0"}, {"-report-timeout", "-1s"}} {
		args := append([]string{"-once", "-config", cfg}, a...)
		if c := run(args, func(string) string { return "" }, io.Discard); c != 2 {
			t.Fatalf("%v: exit %d", a, c)
		}
	}
	// valid flag is accepted
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	ok := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+api.URL+`"}]}`)
	if c := run([]string{"-once", "-report-timeout", "5s", "-config", ok}, func(string) string { return "" }, io.Discard); c != 0 {
		t.Fatalf("valid timeout: exit %d", c)
	}
	// non-duration flag
	if c := run([]string{"-once", "-report-timeout", "abc", "-config", cfg}, func(string) string { return "" }, io.Discard); c != 2 {
		t.Fatalf("non-duration: exit %d", c)
	}
	// env cases
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name string
		cfg  string
		args []string
		env  map[string]string
		code int
	}{
		{"env timeout zero", cfg, nil, map[string]string{"PROBE_REPORT_TIMEOUT": "0"}, 2},
		{"env timeout negative", cfg, nil, map[string]string{"PROBE_REPORT_TIMEOUT": "-1s"}, 2},
		{"env timeout not a duration", cfg, nil, map[string]string{"PROBE_REPORT_TIMEOUT": "abc"}, 2},
		{"env timeout valid", ok, nil, map[string]string{"PROBE_REPORT_TIMEOUT": "3s"}, 0},
		{"env timeout blank", ok, nil, map[string]string{"PROBE_REPORT_TIMEOUT": " "}, 0},
		{"flag beats bad env", ok, []string{"-report-timeout", "5s"}, map[string]string{"PROBE_REPORT_TIMEOUT": "abc"}, 0},
		{"bad timeout flag", cfg, []string{"-report-timeout", "0"}, map[string]string{"PROBE_REPORT_TIMEOUT": "5s"}, 2},
	} {
		args := append([]string{"-once", "-config", tc.cfg}, tc.args...)
		if c := run(args, mk(tc.env), io.Discard); c != tc.code {
			t.Fatalf("%s: exit %d, want %d", tc.name, c, tc.code)
		}
	}
}

func TestReportTimeoutWiring(t *testing.T) {
	// API that sleeps for a given duration before responding
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/probes/results") {
			time.Sleep(100 * time.Millisecond)
			w.WriteHeader(201)
		} else {
			w.WriteHeader(200)
		}
	}))
	defer slow.Close()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer target.Close()

	// With a 50ms timeout, reporting should fail (sleeps 100ms).
	cfg := writeCfg(t, `{"api_url":"`+slow.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	if c := run([]string{"-once", "-report-timeout", "50ms", "-config", cfg}, func(string) string { return "" }, io.Discard); c != 1 {
		t.Fatalf("short timeout: exit %d, want 1", c)
	}

	// With a 500ms timeout, reporting should succeed.
	if c := run([]string{"-once", "-report-timeout", "500ms", "-config", cfg}, func(string) string { return "" }, io.Discard); c != 0 {
		t.Fatalf("long timeout: exit %d, want 0", c)
	}
}

func TestRetryEnvLogged(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	orig := os.Stderr
	os.Stderr = w
	defer func() { os.Stderr = orig }()
	started := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(r)
		for sc.Scan() {
			if strings.Contains(sc.Text(), "probe started") {
				started <- sc.Text()
				break
			}
		}
		io.Copy(io.Discard, r)
	}()
	env := map[string]string{"PROBE_RETRIES": "5", "PROBE_RETRY_BASE": "75ms", "PROBE_CONCURRENCY": "4", "PROBE_MAX_BUFFER": "7"}
	done := make(chan int)
	go func() { done <- run([]string{"-config", cfg}, func(k string) string { return env[k] }, io.Discard) }()
	var line string
	select {
	case line = <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("no probe started line")
	}
	p, _ := os.FindProcess(os.Getpid())
	p.Signal(syscall.SIGTERM)
	if c := <-done; c != 0 {
		t.Fatalf("exit %d", c)
	}
	w.Close()
	if !strings.Contains(line, "log_level=INFO") || !strings.Contains(line, "retries=5") || !strings.Contains(line, "retry_base=75ms") || !strings.Contains(line, "concurrency=4") || !strings.Contains(line, "max_buffer=7") {
		t.Fatalf("probe started line %q lacks env retry settings", line)
	}
	if want := "go_version=" + runtime.Version(); !strings.Contains(line, want) {
		t.Fatalf("probe started line %q lacks %q", line, want)
	}
}

func TestMaxBufferFlag(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	ok := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+api.URL+`"}]}`)
	for _, tc := range []struct {
		arg  string
		code int
	}{{"0", 2}, {"-1", 2}, {"5", 0}} {
		if c := run([]string{"-once", "-config", ok, "-max-buffer", tc.arg}, func(string) string { return "" }, io.Discard); c != tc.code {
			t.Fatalf("-max-buffer %s: exit %d, want %d", tc.arg, c, tc.code)
		}
	}
}

func TestConcurrencyFlags(t *testing.T) {
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"http://127.0.0.1:1"}]}`)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	ok := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+api.URL+`"}]}`)
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name string
		cfg  string
		args []string
		env  map[string]string
		code int
	}{
		{"flag zero", cfg, []string{"-concurrency", "0"}, nil, 2},
		{"flag negative", cfg, []string{"-concurrency", "-1"}, nil, 2},
		{"env zero", cfg, nil, map[string]string{"PROBE_CONCURRENCY": "0"}, 2},
		{"env not a number", cfg, nil, map[string]string{"PROBE_CONCURRENCY": "abc"}, 2},
		{"env valid", ok, nil, map[string]string{"PROBE_CONCURRENCY": "2"}, 0},
		{"env blank", ok, nil, map[string]string{"PROBE_CONCURRENCY": " "}, 0},
		{"flag beats bad env", ok, []string{"-concurrency", "1"}, map[string]string{"PROBE_CONCURRENCY": "abc"}, 0},
		{"bad flag beats env", cfg, []string{"-concurrency", "0"}, map[string]string{"PROBE_CONCURRENCY": "2"}, 2},
	} {
		args := append([]string{"-once", "-config", tc.cfg}, tc.args...)
		if c := run(args, mk(tc.env), io.Discard); c != tc.code {
			t.Fatalf("%s: exit %d, want %d", tc.name, c, tc.code)
		}
	}
}

func TestMaxBufferEnv(t *testing.T) {
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"http://127.0.0.1:1"}]}`)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	ok := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+api.URL+`"}]}`)
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name string
		cfg  string
		args []string
		env  map[string]string
		code int
	}{
		{"env zero", cfg, nil, map[string]string{"PROBE_MAX_BUFFER": "0"}, 2},
		{"env not a number", cfg, nil, map[string]string{"PROBE_MAX_BUFFER": "abc"}, 2},
		{"env valid", ok, nil, map[string]string{"PROBE_MAX_BUFFER": "5"}, 0},
		{"env blank", ok, nil, map[string]string{"PROBE_MAX_BUFFER": " "}, 0},
		{"flag beats bad env", ok, []string{"-max-buffer", "5"}, map[string]string{"PROBE_MAX_BUFFER": "abc"}, 0},
		{"bad flag beats env", cfg, []string{"-max-buffer", "0"}, map[string]string{"PROBE_MAX_BUFFER": "5"}, 2},
	} {
		args := append([]string{"-once", "-config", tc.cfg}, tc.args...)
		if c := run(args, mk(tc.env), io.Discard); c != tc.code {
			t.Fatalf("%s: exit %d, want %d", tc.name, c, tc.code)
		}
	}
}

func TestEnvOverrideMaxBuffer(t *testing.T) {
	const def = 1000
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name     string
		explicit map[string]bool
		env      map[string]string
		want     int
		err      string
	}{
		{"no env", nil, nil, def, ""},
		{"env applies, trimmed", nil, map[string]string{"PROBE_MAX_BUFFER": " 7 "}, 7, ""},
		{"blank is unset", nil, map[string]string{"PROBE_MAX_BUFFER": " "}, def, ""},
		{"flag wins", map[string]bool{"max-buffer": true}, map[string]string{"PROBE_MAX_BUFFER": "7"}, def, ""},
		{"out of range passes through", nil, map[string]string{"PROBE_MAX_BUFFER": "0"}, 0, ""},
		{"bad value", nil, map[string]string{"PROBE_MAX_BUFFER": "x"}, 0, `PROBE_MAX_BUFFER: invalid value "x"`},
		{"bad ignored under flag", map[string]bool{"max-buffer": true}, map[string]string{"PROBE_MAX_BUFFER": "x"}, def, ""},
	} {
		_, _, _, _, m, err := envOverride(tc.explicit, 2, 200*time.Millisecond, 10*time.Second, 10, def, mk(tc.env))
		if tc.err != "" {
			if err == nil || err.Error() != tc.err {
				t.Fatalf("%s: err %v, want %q", tc.name, err, tc.err)
			}
			continue
		}
		if err != nil || m != tc.want {
			t.Fatalf("%s: got %d, %v; want %d", tc.name, m, err, tc.want)
		}
	}
}

func TestEnvOverride(t *testing.T) {
	const defRetries, defBase, defConc = 2, 200 * time.Millisecond, 10
	defTimeout := 10 * time.Second
	mk := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	for _, tc := range []struct {
		name     string
		explicit map[string]bool
		env      map[string]string
		retries  int
		base     time.Duration
		timeout  time.Duration
		conc     int
		err      string
	}{
		{"no env", nil, nil, defRetries, defBase, defTimeout, defConc, ""},
		{"env applies", nil, map[string]string{"PROBE_RETRIES": "5", "PROBE_RETRY_BASE": "1s"}, 5, time.Second, defTimeout, defConc, ""},
		{"env trimmed", nil, map[string]string{"PROBE_RETRIES": " 0 ", "PROBE_RETRY_BASE": " 50ms\n"}, 0, 50 * time.Millisecond, defTimeout, defConc, ""},
		{"blank is unset", nil, map[string]string{"PROBE_RETRIES": "  ", "PROBE_RETRY_BASE": ""}, defRetries, defBase, defTimeout, defConc, ""},
		{"flags win", map[string]bool{"retries": true, "retry-base": true}, map[string]string{"PROBE_RETRIES": "5", "PROBE_RETRY_BASE": "1s"}, defRetries, defBase, defTimeout, defConc, ""},
		{"one flag, one env", map[string]bool{"retries": true}, map[string]string{"PROBE_RETRIES": "5", "PROBE_RETRY_BASE": "1s"}, defRetries, time.Second, defTimeout, defConc, ""},
		{"out of range passes through", nil, map[string]string{"PROBE_RETRIES": "-1", "PROBE_RETRY_BASE": "0"}, -1, 0, defTimeout, defConc, ""},
		{"bad retries", nil, map[string]string{"PROBE_RETRIES": "x"}, 0, 0, 0, 0, `PROBE_RETRIES: invalid value "x"`},
		{"bad base", nil, map[string]string{"PROBE_RETRY_BASE": "5"}, 0, 0, 0, 0, `PROBE_RETRY_BASE: invalid value "5"`},
		{"bad env ignored under flag", map[string]bool{"retries": true, "retry-base": true}, map[string]string{"PROBE_RETRIES": "x", "PROBE_RETRY_BASE": "y"}, defRetries, defBase, defTimeout, defConc, ""},
		{"timeout env applies", nil, map[string]string{"PROBE_REPORT_TIMEOUT": "5s"}, defRetries, defBase, 5 * time.Second, defConc, ""},
		{"timeout env trimmed", nil, map[string]string{"PROBE_REPORT_TIMEOUT": " 3s "}, defRetries, defBase, 3 * time.Second, defConc, ""},
		{"timeout blank is unset", nil, map[string]string{"PROBE_REPORT_TIMEOUT": ""}, defRetries, defBase, defTimeout, defConc, ""},
		{"timeout flag wins", map[string]bool{"report-timeout": true}, map[string]string{"PROBE_REPORT_TIMEOUT": "5s"}, defRetries, defBase, defTimeout, defConc, ""},
		{"bad timeout", nil, map[string]string{"PROBE_REPORT_TIMEOUT": "x"}, 0, 0, 0, 0, `PROBE_REPORT_TIMEOUT: invalid value "x"`},
		{"bad timeout ignored under flag", map[string]bool{"report-timeout": true}, map[string]string{"PROBE_REPORT_TIMEOUT": "x"}, defRetries, defBase, defTimeout, defConc, ""},
		{"conc env applies", nil, map[string]string{"PROBE_CONCURRENCY": " 3 "}, defRetries, defBase, defTimeout, 3, ""},
		{"conc blank is unset", nil, map[string]string{"PROBE_CONCURRENCY": " "}, defRetries, defBase, defTimeout, defConc, ""},
		{"conc flag wins", map[string]bool{"concurrency": true}, map[string]string{"PROBE_CONCURRENCY": "3"}, defRetries, defBase, defTimeout, defConc, ""},
		{"conc out of range passes through", nil, map[string]string{"PROBE_CONCURRENCY": "0"}, defRetries, defBase, defTimeout, 0, ""},
		{"bad conc", nil, map[string]string{"PROBE_CONCURRENCY": "x"}, 0, 0, 0, 0, `PROBE_CONCURRENCY: invalid value "x"`},
		{"bad conc ignored under flag", map[string]bool{"concurrency": true}, map[string]string{"PROBE_CONCURRENCY": "x"}, defRetries, defBase, defTimeout, defConc, ""},
	} {
		r, b, to, c, _, err := envOverride(tc.explicit, defRetries, defBase, defTimeout, defConc, 1000, mk(tc.env))
		if tc.err != "" {
			if err == nil || err.Error() != tc.err {
				t.Fatalf("%s: err %v, want %q", tc.name, err, tc.err)
			}
			continue
		}
		if err != nil || r != tc.retries || b != tc.base || to != tc.timeout || c != tc.conc {
			t.Fatalf("%s: got %d, %v, %v, %d, %v; want %d, %v, %v, %d", tc.name, r, b, to, c, err, tc.retries, tc.base, tc.timeout, tc.conc)
		}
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

func TestIntervalFlag(t *testing.T) {
	noenv := func(string) string { return "" }
	cfg := writeCfg(t, `{"api_url":"http://a","interval_seconds":30,"probes":[{"name":"a","service_id":1,"url":"http://x/a"}]}`)
	cases := []struct {
		name   string
		args   []string
		code   int
		stdout string
		stderr string
	}{
		{name: "zero", args: []string{"-validate", "-interval", "0", "-config", cfg}, code: 2, stderr: "probe: -interval must be >= 1"},
		{name: "negative", args: []string{"-validate", "-interval", "-1", "-config", cfg}, code: 2, stderr: "probe: -interval must be >= 1"},
		{name: "fraction", args: []string{"-validate", "-interval", "1.5", "-config", cfg}, code: 2, stderr: "invalid value"},
		{name: "not a number", args: []string{"-validate", "-interval", "abc", "-config", cfg}, code: 2, stderr: "invalid value"},
		{name: "inherited timeout above override", args: []string{"-validate", "-interval", "1", "-config", cfg}, code: 2, stderr: "probes[0] (a): timeout_seconds (5, from config) must be <= interval_seconds (1)"},
		{name: "valid", args: []string{"-validate", "-interval", "7", "-config", cfg}, code: 0, stdout: "config ok: source=file:" + cfg + " probes=1\n"},
		{name: "print-config", args: []string{"-print-config", "-interval", "7", "-config", cfg}, code: 0, stdout: `"interval_seconds": 7,`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var out bytes.Buffer
			var code int
			errOut := captureStderr(t, func() { code = run(c.args, noenv, &out) })
			if code != c.code {
				t.Fatalf("exit %d, want %d; stderr: %s", code, c.code, errOut)
			}
			if !strings.Contains(out.String(), c.stdout) {
				t.Fatalf("stdout %q, want %q", out.String(), c.stdout)
			}
			if !strings.Contains(errOut, c.stderr) {
				t.Fatalf("stderr: %s, want %q", errOut, c.stderr)
			}
		})
	}
}

// TestIntervalFlagSurvivesSIGHUP checks that -interval is logged at start and
// still applies after a reload re-reads the file (which says 30s).
func TestIntervalFlagSurvivesSIGHUP(t *testing.T) {
	hits := make(chan string, 100)
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { hits <- r.URL.Path }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	mk := func(path string) string {
		return `{"api_url":"` + api.URL + `","interval_seconds":30,"timeout_seconds":1,"probes":[{"name":"a","service_id":1,"url":"` + target.URL + path + `"}]}`
	}
	cfg := writeCfg(t, mk("/one"))
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	orig := os.Stderr
	os.Stderr = w
	defer func() { os.Stderr = orig }()
	started := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(r)
		for sc.Scan() {
			if strings.Contains(sc.Text(), "probe started") {
				started <- sc.Text()
				break
			}
		}
		io.Copy(io.Discard, r)
	}()
	done := make(chan int)
	go func() {
		done <- run([]string{"-interval", "1", "-config", cfg}, func(string) string { return "" }, io.Discard)
	}()
	var line string
	select {
	case line = <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("no probe started line")
	}
	for _, want := range []string{"interval_seconds=1 ", "interval_override=true"} {
		if !strings.Contains(line, want) {
			t.Fatalf("probe started line %q lacks %q", line, want)
		}
	}
	// wait skips hits for other paths (runs before the reload took effect).
	wait := func(want string) {
		t.Helper()
		deadline := time.After(10 * time.Second)
		for {
			select {
			case got := <-hits:
				if got == want {
					return
				}
			case <-deadline:
				t.Fatalf("no hit for %s", want)
			}
		}
	}
	wait("/one")
	wait("/one") // a second run within 10s: the 1s override, not the file's 30s
	p, _ := os.FindProcess(os.Getpid())
	if err := os.WriteFile(cfg, []byte(mk("/two")), 0o600); err != nil {
		t.Fatal(err)
	}
	p.Signal(syscall.SIGHUP)
	wait("/two") // the changed probe runs at once after the reload
	wait("/two") // and again within 10s, so the reloaded config kept the override
	p.Signal(syscall.SIGTERM)
	select {
	case c := <-done:
		if c != 0 {
			t.Fatalf("exit %d", c)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("did not stop")
	}
	w.Close()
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

// setStdin makes -config - read s for the rest of the test.
func setStdin(t *testing.T, s string) {
	t.Helper()
	orig := stdin
	stdin = strings.NewReader(s)
	t.Cleanup(func() { stdin = orig })
}

func TestSIGHUPIgnoredForStdin(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	setStdin(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	errOut := captureStderr(t, func() {
		done := make(chan int)
		go func() { done <- run([]string{"-config", "-"}, func(string) string { return "" }, io.Discard) }()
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
	})
	for _, want := range []string{"config_source=stdin", "SIGHUP ignored: config comes from stdin"} {
		if !strings.Contains(errOut, want) {
			t.Errorf("stderr lacks %q: %s", want, errOut)
		}
	}
}

func TestStdinConfig(t *testing.T) {
	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { targetHits.Add(1) }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	js := `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + target.URL + `","headers":{"Authorization":"Bearer SECRET"}}]}`
	file := writeCfg(t, strings.Replace(js, `"name":"a"`, `"name":"from-file"`, 1))

	t.Run("validate", func(t *testing.T) {
		setStdin(t, js)
		code, out, errOut := runCapturedEnv(t, []string{"-validate", "-config", "-"}, map[string]string{"PROBE_CONFIG": file})
		if code != 0 || out != "config ok: source=stdin probes=1\n" {
			t.Fatalf("exit %d, stdout %q, stderr %s", code, out, errOut)
		}
	})
	t.Run("print-config", func(t *testing.T) {
		setStdin(t, js)
		code, out, errOut := runCaptured(t, []string{"-print-config", "-config", "-"})
		if code != 0 || !strings.Contains(out, `"name": "a"`) || strings.Contains(out, "SECRET") {
			t.Fatalf("exit %d, stdout %q, stderr %s", code, out, errOut)
		}
	})
	t.Run("once", func(t *testing.T) {
		setStdin(t, js)
		before := targetHits.Load()
		code, _, errOut := runCaptured(t, []string{"-once", "-config", "-"})
		if code != 0 || targetHits.Load() != before+1 {
			t.Fatalf("exit %d, hits %d, stderr %s", code, targetHits.Load()-before, errOut)
		}
	})
	t.Run("interval", func(t *testing.T) {
		setStdin(t, js)
		code, out, errOut := runCaptured(t, []string{"-print-config", "-config", "-", "-interval", "7"})
		if code != 0 || !strings.Contains(out, `"interval_seconds": 7,`) {
			t.Fatalf("exit %d, stdout %q, stderr %s", code, out, errOut)
		}
	})
	for _, c := range []struct{ name, stdin, stderr string }{
		{"empty", "", "probe: stdin: config is empty"},
		{"blank", " \n", "probe: stdin: config is empty"},
		{"invalid", "{", "probe: stdin: parse config:"},
		{"trailing data", js + " SECRET", "unexpected data after the config object"},
	} {
		t.Run(c.name, func(t *testing.T) {
			setStdin(t, c.stdin)
			code, out, errOut := runCapturedEnv(t, []string{"-validate", "-config", "-"}, map[string]string{"PROBE_CONFIG": file})
			if code != 2 || out != "" || !strings.Contains(errOut, c.stderr) || strings.Contains(errOut, "SECRET") {
				t.Fatalf("exit %d, stdout %q, stderr %s; want 2 and %q", code, out, errOut, c.stderr)
			}
		})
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

func TestVersionFlag(t *testing.T) {
	var out bytes.Buffer
	if c := run([]string{"-version"}, func(string) string { return "" }, &out); c != 0 {
		t.Fatalf("exit %d, want 0", c)
	}
	want := "tidepool-probe " + version.Version + "\n"
	if out.String() != want {
		t.Fatalf("stdout %q, want %q", out.String(), want)
	}
}

func TestVersionFlagWithOtherFlags(t *testing.T) {
	var out bytes.Buffer
	if c := run([]string{"-version", "-once", "-retries", "-1"}, func(string) string { return "" }, &out); c != 0 {
		t.Fatalf("exit %d, want 0", c)
	}
	want := "tidepool-probe " + version.Version + "\n"
	if out.String() != want {
		t.Fatalf("stdout %q, want %q", out.String(), want)
	}
}

func TestVersionLogged(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	orig := os.Stderr
	os.Stderr = w
	defer func() { os.Stderr = orig }()
	started := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(r)
		for sc.Scan() {
			if strings.Contains(sc.Text(), "probe started") {
				started <- sc.Text()
				break
			}
		}
		io.Copy(io.Discard, r)
	}()
	done := make(chan int)
	go func() { done <- run([]string{"-config", cfg}, func(string) string { return "" }, io.Discard) }()
	var line string
	select {
	case line = <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("no probe started line")
	}
	p, _ := os.FindProcess(os.Getpid())
	p.Signal(syscall.SIGTERM)
	if c := <-done; c != 0 {
		t.Fatalf("exit %d", c)
	}
	w.Close()
	want := "version=" + version.Version
	if !strings.Contains(line, want) {
		t.Fatalf("probe started line %q lacks %q", line, want)
	}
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

func TestHeadersLoggedByName(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`","headers":{"X-Token":"TOPSECRET"}}]}`)
	old := os.Stderr
	r, w, _ := os.Pipe()
	os.Stderr = w
	done := make(chan int)
	go func() { done <- run([]string{"-config", cfg}, func(string) string { return "" }, io.Discard) }()
	time.Sleep(500 * time.Millisecond)
	p, _ := os.FindProcess(os.Getpid())
	p.Signal(syscall.SIGTERM)
	<-done
	w.Close()
	os.Stderr = old
	b, _ := io.ReadAll(r)
	if !strings.Contains(string(b), "x-token") || strings.Contains(string(b), "TOPSECRET") {
		t.Fatalf("stderr: %s", b)
	}
}

func TestParseLogLevel(t *testing.T) {
	for in, want := range map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError, "DEBUG": slog.LevelDebug, " Warn ": slog.LevelWarn} {
		if got, err := parseLogLevel(in); err != nil || got != want {
			t.Errorf("%q: got %v, %v", in, got, err)
		}
	}
	for _, in := range []string{"", "trace", "warning", "INFO+2"} {
		if _, err := parseLogLevel(in); err == nil {
			t.Errorf("%q: want error", in)
		}
	}
}

// runCaptured runs the probe with stderr captured and returns exit code, stdout and stderr.
func runCaptured(t *testing.T, args []string) (int, string, string) {
	t.Helper()
	return runCapturedEnv(t, args, nil)
}

func runCapturedEnv(t *testing.T, args []string, env map[string]string) (int, string, string) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	orig := os.Stderr
	os.Stderr = w
	defer func() { os.Stderr = orig }()
	var out strings.Builder
	got := make(chan string)
	go func() { b, _ := io.ReadAll(r); got <- string(b) }()
	code := run(args, func(k string) string { return env[k] }, &out)
	w.Close()
	return code, out.String(), <-got
}

func TestLogLevel(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer up.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+up.URL+`"},{"name":"b","service_id":2,"url":"http://127.0.0.1:1","timeout_seconds":1}]}`)
	base := []string{"-once", "-retries", "0", "-config", cfg}

	code, stdout, stderr := runCaptured(t, append([]string{"-log-level", "bogus"}, base...))
	if code != 2 || stdout != "" || !strings.Contains(stderr, `probe: -log-level: invalid value "bogus"`) {
		t.Fatalf("bogus: exit %d stdout %q stderr %q", code, stdout, stderr)
	}
	for _, tc := range []struct {
		args        []string
		cycle, down bool
	}{
		{nil, true, true},
		{[]string{"-log-level", "INFO"}, true, true},
		{[]string{"-log-level", "warn"}, false, true},
		{[]string{"-log-level", "error"}, false, false},
	} {
		code, _, stderr := runCaptured(t, append(append([]string{}, tc.args...), base...))
		if code != 0 {
			t.Fatalf("%v: exit %d", tc.args, code)
		}
		if got := strings.Contains(stderr, "probe cycle"); got != tc.cycle {
			t.Errorf("%v: probe cycle present=%v\n%s", tc.args, got, stderr)
		}
		if got := strings.Contains(stderr, "probe.down"); got != tc.down {
			t.Errorf("%v: probe.down present=%v\n%s", tc.args, got, stderr)
		}
	}
}

func TestLogLevelEnv(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer up.Close()
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) }))
	defer down.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+up.URL+`"},{"name":"b","service_id":2,"url":"`+down.URL+`","timeout_seconds":1}]}`)
	base := []string{"-once", "-retries", "0", "-config", cfg}

	code, _, stderr := runCapturedEnv(t, append([]string{"-config", cfg, "-once", "-retries", "0"}, []string{"-log-level", "bogus"}...), nil)
	if code != 2 || !strings.Contains(stderr, `probe: -log-level: invalid value "bogus"`) {
		t.Fatalf("bad flag: exit %d stderr %q", code, stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": "bogus"})
	if code != 2 || !strings.Contains(stderr, `probe: PROBE_LOG_LEVEL: invalid value "bogus"`) {
		t.Fatalf("bad env: exit %d stderr %q", code, stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": "bogus", "PROBE_CONFIG_JSON": `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + up.URL + `"}]}`})
	if code != 2 || !strings.Contains(stderr, `probe: PROBE_LOG_LEVEL: invalid value "bogus"`) {
		t.Fatalf("bad env with other env: exit %d stderr %q", code, stderr)
	}

	code, _, stderr = runCapturedEnv(t, append([]string{"-log-level", "info"}, base...), map[string]string{"PROBE_LOG_LEVEL": "error"})
	if code != 0 || strings.Contains(stderr, `probe: PROBE_LOG_LEVEL:`) {
		t.Fatalf("flag beats env: exit %d stderr %q", code, stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": "warn"})
	if code != 0 {
		t.Fatalf("env warn: exit %d", code)
	}
	if !strings.Contains(stderr, "probe.down") || strings.Contains(stderr, "probe cycle") {
		t.Fatalf("env warn: stderr %q (should have probe.down but not probe cycle)", stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": " "})
	if code != 0 {
		t.Fatalf("env blank: exit %d", code)
	}
	if !strings.Contains(stderr, "probe.down") || !strings.Contains(stderr, "probe cycle") {
		t.Fatalf("env blank: should behave as default, stderr %q", stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": ""})
	if code != 0 {
		t.Fatalf("env empty: exit %d", code)
	}
	if !strings.Contains(stderr, "probe.down") || !strings.Contains(stderr, "probe cycle") {
		t.Fatalf("env empty: should behave as default, stderr %q", stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": "WARN"})
	if code != 0 {
		t.Fatalf("env WARN uppercase: exit %d", code)
	}
	if !strings.Contains(stderr, "probe.down") || strings.Contains(stderr, "probe cycle") {
		t.Fatalf("env WARN: stderr %q (should have probe.down but not probe cycle)", stderr)
	}

	code, _, stderr = runCapturedEnv(t, append(base, nil...), map[string]string{"PROBE_LOG_LEVEL": "debug"})
	if code != 0 {
		t.Fatalf("env debug: exit %d", code)
	}
}

func TestValidateFlag(t *testing.T) {
	var targetHits, apiHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { targetHits.Add(1) }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { apiHits.Add(1); w.WriteHeader(201) }))
	defer api.Close()
	noenv := func(string) string { return "" }
	good := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`/a"},{"name":"b","service_id":2,"url":"`+target.URL+`/b"}]}`)
	dup := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`/h"},{"name":"b","service_id":1,"url":"`+target.URL+`/h/"}]}`)
	bad := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"","service_id":1,"url":"`+target.URL+`"},{"name":"b","service_id":0,"url":"nope"}]}`)

	cases := []struct {
		name       string
		args       []string
		env        func(string) string
		code       int
		stdout     string // substring; "" means stdout must be empty
		stderr     string
		stderrMany []string
	}{
		{name: "valid", args: []string{"-validate", "-config", good}, env: noenv, code: 0, stdout: "config ok: source=file:" + good + " probes=2"},
		{name: "valid with -once and -json", args: []string{"-validate", "-once", "-json", "-config", good}, env: noenv, code: 0, stdout: "config ok"},
		{name: "empty config", args: []string{"-validate", "-config", writeCfg(t, `{}`)}, env: noenv, code: 2, stderr: "invalid config"},
		{name: "every problem", args: []string{"-validate", "-config", bad}, env: noenv, code: 2, stderrMany: []string{"invalid config", "probes[0]", "probes[1]"}},
		{name: "no source", args: []string{"-validate"}, env: noenv, code: 2},
		{name: "trailing data", args: []string{"-validate", "-config", writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`/a"}]} x`)}, env: noenv, code: 2, stderr: "unexpected data after the config object"},
		{name: "env json valid", args: []string{"-validate"}, env: func(k string) string {
			if k == "PROBE_CONFIG_JSON" {
				return `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + target.URL + `"}]}`
			}
			return ""
		}, code: 0, stdout: "source=env:PROBE_CONFIG_JSON probes=1"},
		{name: "env json invalid does not fall back", args: []string{"-validate"}, env: func(k string) string {
			switch k {
			case "PROBE_CONFIG_JSON":
				return `{bad`
			case "PROBE_CONFIG":
				return good
			}
			return ""
		}, code: 2, stderr: "PROBE_CONFIG_JSON"},
		{name: "bad env retries", args: []string{"-validate", "-config", good}, env: func(k string) string {
			if k == "PROBE_RETRIES" {
				return "abc"
			}
			return ""
		}, code: 2, stderr: "PROBE_RETRIES"},
		{name: "bad flag retries", args: []string{"-validate", "-retries", "-1", "-config", good}, env: noenv, code: 2, stderr: "must be >= 0"},
		{name: "duplicates warn only", args: []string{"-validate", "-config", dup}, env: noenv, code: 0, stdout: "config ok", stderr: "duplicate probe url"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var out bytes.Buffer
			var code int
			errOut := captureStderr(t, func() { code = run(c.args, c.env, &out) })
			if code != c.code {
				t.Fatalf("exit %d, want %d; stderr: %s", code, c.code, errOut)
			}
			if c.stdout == "" && out.Len() != 0 {
				t.Fatalf("stdout should be empty: %q", out.String())
			}
			if c.stdout != "" && (!strings.Contains(out.String(), c.stdout) || strings.Count(out.String(), "\n") != 1) {
				t.Fatalf("stdout: %q, want one line with %q", out.String(), c.stdout)
			}
			if !strings.Contains(errOut, c.stderr) {
				t.Fatalf("stderr: %s, want %q", errOut, c.stderr)
			}
			for _, s := range c.stderrMany {
				if !strings.Contains(errOut, s) {
					t.Fatalf("stderr: %s, want %q", errOut, s)
				}
			}
		})
	}
	if targetHits.Load() != 0 || apiHits.Load() != 0 {
		t.Fatalf("-validate made requests: target=%d api=%d", targetHits.Load(), apiHits.Load())
	}
}

func TestListFlag(t *testing.T) {
	var targetHits, apiHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { targetHits.Add(1) }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { apiHits.Add(1); w.WriteHeader(201) }))
	defer api.Close()
	noenv := func(string) string { return "" }
	good := writeCfg(t, `{"api_url":"`+api.URL+`","interval_seconds":30,"probes":[`+
		`{"name":"a","service_id":1,"url":"`+target.URL+`/a","headers":{"Authorization":"s3cret"}},`+
		`{"name":"b","service_id":2,"method":"HEAD","url":"`+target.URL+`/b","interval_seconds":10,"timeout_seconds":3,"expected_status":[200,204]},`+
		`{"name":"c","service_id":3,"url":"`+target.URL+`/c","expected_status":204}]}`)
	want := "a\t1\tGET\t" + target.URL + "/a\t30s\t5s\t2xx\n" + "b\t2\tHEAD\t" + target.URL + "/b\t10s\t3s\t200,204\n" + "c\t3\tGET\t" + target.URL + "/c\t30s\t5s\t204\n"
	envJSON := func(k string) string {
		if k == "PROBE_CONFIG_JSON" {
			return `{"api_url":"` + api.URL + `","probes":[{"name":"a","service_id":1,"url":"` + target.URL + `/a"}]}`
		}
		return ""
	}

	cases := []struct {
		name   string
		args   []string
		env    func(string) string
		code   int
		stdout string
		stderr string
	}{
		{name: "valid", args: []string{"-list", "-config", good}, env: noenv, code: 0, stdout: want},
		{name: "with -validate", args: []string{"-list", "-validate", "-config", good}, env: noenv, code: 0, stdout: want},
		{name: "with -interval", args: []string{"-list", "-interval", "7", "-config", good}, env: noenv, code: 0, stdout: "a\t1\tGET\t" + target.URL + "/a\t7s\t5s\t2xx\n" + "b\t2\tHEAD\t" + target.URL + "/b\t10s\t3s\t200,204\n" + "c\t3\tGET\t" + target.URL + "/c\t7s\t5s\t204\n"},
		{name: "top-level timeout", args: []string{"-list", "-config", writeCfg(t, `{"api_url":"http://a","timeout_seconds":12,"probes":[{"name":"a","service_id":1,"url":"http://x/a"}]}`)}, env: noenv, code: 0, stdout: "a\t1\tGET\thttp://x/a\t30s\t12s\t2xx\n"},
		{name: "invalid config", args: []string{"-list", "-config", writeCfg(t, `{}`)}, env: noenv, code: 2, stderr: "invalid config"},
		{name: "env json", args: []string{"-list"}, env: envJSON, code: 0, stdout: "a\t1\tGET\t" + target.URL + "/a\t30s\t5s\t2xx\n"},
		{name: "ranges", args: []string{"-list", "-config", writeCfg(t, `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x/a","expected_status":"3xx"},{"name":"b","service_id":1,"url":"http://x/b","expected_status":[204," 200 - 299 ","5xx","200-200"]}]}`)}, env: noenv, code: 0, stdout: "a\t1\tGET\thttp://x/a\t30s\t5s\t3xx\nb\t1\tGET\thttp://x/b\t30s\t5s\t204,2xx,5xx,200\n"},
		{name: "env json invalid does not fall back", args: []string{"-list"}, env: func(k string) string {
			switch k {
			case "PROBE_CONFIG_JSON":
				return `{bad`
			case "PROBE_CONFIG":
				return good
			}
			return ""
		}, code: 2, stderr: "PROBE_CONFIG_JSON"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var out bytes.Buffer
			var code int
			errOut := captureStderr(t, func() { code = run(c.args, c.env, &out) })
			if code != c.code {
				t.Fatalf("exit %d, want %d; stderr: %s", code, c.code, errOut)
			}
			if out.String() != c.stdout {
				t.Fatalf("stdout %q, want %q", out.String(), c.stdout)
			}
			if !strings.Contains(errOut, c.stderr) {
				t.Fatalf("stderr: %s, want %q", errOut, c.stderr)
			}
			if strings.Contains(out.String()+errOut, "s3cret") || strings.Contains(out.String()+errOut, "Authorization") {
				t.Fatalf("header leaked: %q %q", out.String(), errOut)
			}
		})
	}
	if targetHits.Load() != 0 || apiHits.Load() != 0 {
		t.Fatalf("-list made requests: target=%d api=%d", targetHits.Load(), apiHits.Load())
	}
}

func TestPrintConfigFlag(t *testing.T) {
	var targetHits, apiHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { targetHits.Add(1) }))
	defer target.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { apiHits.Add(1); w.WriteHeader(201) }))
	defer api.Close()
	noenv := func(string) string { return "" }
	good := writeCfg(t, `{"api_url":"`+api.URL+`/","timeout_seconds":7,"probes":[`+
		`{"name":"a","service_id":1,"url":"`+target.URL+`/a","headers":{"Authorization":"s3cret"}},`+
		`{"name":"b","service_id":2,"method":"HEAD","url":"`+target.URL+`/b","interval_seconds":10,"timeout_seconds":3,"expected_status":[200,"3xx","500-503"],"max_redirects":0}]}`)
	envJSON := `{"api_url":"` + api.URL + `","probes":[{"name":"fromenv","service_id":1,"url":"` + target.URL + `/e"}]}`

	// wantConfig checks the printed config: defaults applied, header values masked.
	wantConfig := func(t *testing.T, c *config.Config) {
		t.Helper()
		if c.APIURL != api.URL || c.IntervalSeconds != config.DefaultIntervalSeconds || c.TimeoutSeconds != 7 || c.BatchSize != config.DefaultBatchSize || len(c.Probes) != 2 {
			t.Fatalf("config: %+v", c)
		}
		a, b := c.Probes[0], c.Probes[1]
		if a.TimeoutSeconds != 7 || a.IntervalSeconds != 0 || a.Method != "" || a.ExpectedStatus != nil || a.MaxRedirects != nil || a.Headers["Authorization"] != "***" || len(a.Headers) != 1 {
			t.Fatalf("probe a: %+v", a)
		}
		if b.TimeoutSeconds != 3 || b.IntervalSeconds != 10 || b.Method != "HEAD" || b.ExpectedStatus.String() != "200,3xx,500-503" || b.MaxRedirects == nil || *b.MaxRedirects != 0 || b.Headers != nil {
			t.Fatalf("probe b: %+v", b)
		}
	}

	cases := []struct {
		name   string
		args   []string
		env    func(string) string
		code   int
		check  func(t *testing.T, c *config.Config) // nil means stdout must be empty
		stdout string                               // exact stdout, when set
		stderr string
	}{
		{name: "valid", args: []string{"-print-config", "-config", good}, env: noenv, code: 0, check: wantConfig},
		{name: "with -validate -once -json", args: []string{"-print-config", "-validate", "-once", "-json", "-config", good}, env: noenv, code: 0, check: wantConfig},
		{name: "-list wins", args: []string{"-print-config", "-list", "-config", good}, env: noenv, code: 0,
			stdout: "a\t1\tGET\t" + target.URL + "/a\t30s\t7s\t2xx\n" + "b\t2\tHEAD\t" + target.URL + "/b\t10s\t3s\t200,3xx,500-503\n"},
		{name: "TIDEPOOL_API_URL override", args: []string{"-print-config", "-config", good}, env: func(k string) string {
			if k == "TIDEPOOL_API_URL" {
				return "http://override:9/"
			}
			return ""
		}, code: 0, check: func(t *testing.T, c *config.Config) {
			if c.APIURL != "http://override:9" {
				t.Fatalf("api_url %q", c.APIURL)
			}
		}},
		{name: "env json", args: []string{"-print-config"}, env: func(k string) string {
			if k == "PROBE_CONFIG_JSON" {
				return envJSON
			}
			return ""
		}, code: 0, check: func(t *testing.T, c *config.Config) {
			if len(c.Probes) != 1 || c.Probes[0].Name != "fromenv" || c.Probes[0].TimeoutSeconds != config.DefaultTimeoutSeconds || c.TimeoutSeconds != config.DefaultTimeoutSeconds {
				t.Fatalf("config: %+v", c)
			}
		}},
		{name: "-config beats env json", args: []string{"-print-config", "-config", good}, env: func(k string) string {
			if k == "PROBE_CONFIG_JSON" {
				return envJSON
			}
			return ""
		}, code: 0, check: wantConfig},
		{name: "invalid config", args: []string{"-print-config", "-config", writeCfg(t, `{}`)}, env: noenv, code: 2, stderr: "invalid config"},
		{name: "env json invalid does not fall back", args: []string{"-print-config"}, env: func(k string) string {
			switch k {
			case "PROBE_CONFIG_JSON":
				return `{bad`
			case "PROBE_CONFIG":
				return good
			}
			return ""
		}, code: 2, stderr: "PROBE_CONFIG_JSON"},
		{name: "userinfo in api_url", args: []string{"-print-config", "-config", writeCfg(t, `{"api_url":"http://u:s3cret@api","probes":[{"name":"a","service_id":1,"url":"http://x/a"}]}`)}, env: noenv, code: 2, stderr: "must not contain credentials"},
		{name: "userinfo in probe url", args: []string{"-print-config", "-config", writeCfg(t, `{"api_url":"http://api","probes":[{"name":"a","service_id":1,"url":"http://u:s3cret@x/a"}]}`)}, env: noenv, code: 2, stderr: "must not contain credentials"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var out bytes.Buffer
			var code int
			errOut := captureStderr(t, func() { code = run(c.args, c.env, &out) })
			if code != c.code {
				t.Fatalf("exit %d, want %d; stderr: %s", code, c.code, errOut)
			}
			if !strings.Contains(errOut, c.stderr) {
				t.Fatalf("stderr: %s, want %q", errOut, c.stderr)
			}
			if strings.Contains(out.String()+errOut, "s3cret") {
				t.Fatalf("secret leaked: %q %q", out.String(), errOut)
			}
			switch {
			case c.stdout != "":
				if out.String() != c.stdout {
					t.Fatalf("stdout %q, want %q", out.String(), c.stdout)
				}
			case c.check == nil:
				if out.Len() != 0 {
					t.Fatalf("stdout should be empty: %q", out.String())
				}
			default:
				// The output is the config file format: it loads again as is.
				cfg, err := config.Parse(out.Bytes(), nil)
				if err != nil {
					t.Fatalf("output does not load: %v\n%s", err, out.String())
				}
				c.check(t, cfg)
			}
		})
	}
	if targetHits.Load() != 0 || apiHits.Load() != 0 {
		t.Fatalf("-print-config made requests: target=%d api=%d", targetHits.Load(), apiHits.Load())
	}
}

// TestPrintConfigRoundTrip feeds -print-config output back to -config: it loads
// and prints the same JSON again.
func TestPrintConfigRoundTrip(t *testing.T) {
	noenv := func(string) string { return "" }
	src := writeCfg(t, `{"api_url":"http://api","probes":[{"name":"a","service_id":1,"url":"http://x/a","headers":{"X-Key":"k"}},{"name":"b","service_id":2,"url":"http://x/b","expected_status":204}]}`)
	var first, second bytes.Buffer
	if code := run([]string{"-print-config", "-config", src}, noenv, &first); code != 0 {
		t.Fatalf("first: exit %d", code)
	}
	if !strings.Contains(first.String(), `"expected_status": 0`) || !strings.HasSuffix(first.String(), "}\n") {
		t.Fatalf("first output: %s", first.String())
	}
	var v map[string]any
	if err := json.Unmarshal(first.Bytes(), &v); err != nil {
		t.Fatalf("not JSON: %v", err)
	}
	if code := run([]string{"-print-config", "-config", writeCfg(t, first.String())}, noenv, &second); code != 0 {
		t.Fatalf("second: exit %d", code)
	}
	if first.String() != second.String() {
		t.Fatalf("round trip differs:\n%s\n---\n%s", first.String(), second.String())
	}
}

func TestLogFormat(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer up.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+up.URL+`"},{"name":"b","service_id":2,"url":"http://127.0.0.1:1","timeout_seconds":1}]}`)
	base := []string{"-once", "-retries", "0", "-config", cfg}

	code, stdout, stderr := runCaptured(t, append([]string{"-log-format", "bogus"}, base...))
	if code != 2 || stdout != "" || !strings.Contains(stderr, `probe: -log-format: invalid value "bogus"`) {
		t.Fatalf("bogus: exit %d stdout %q stderr %q", code, stdout, stderr)
	}
	for _, args := range [][]string{nil, {"-log-format", "TEXT"}} {
		code, _, stderr := runCaptured(t, append(append([]string{}, args...), base...))
		if code != 0 || !strings.Contains(stderr, "probe.down") {
			t.Fatalf("%v: exit %d\n%s", args, code, stderr)
		}
		for _, l := range strings.Split(strings.TrimSpace(stderr), "\n") {
			if json.Valid([]byte(l)) {
				t.Errorf("%v: text line is JSON: %s", args, l)
			}
		}
	}
	for _, tc := range []struct {
		args []string
		up   bool
	}{
		{[]string{"-log-format", "json"}, true},
		{[]string{"-log-format", "json", "-log-level", "warn"}, false},
	} {
		code, _, stderr := runCaptured(t, append(append([]string{}, tc.args...), base...))
		if code != 0 {
			t.Fatalf("%v: exit %d", tc.args, code)
		}
		var down, cycle bool
		for _, l := range strings.Split(strings.TrimSpace(stderr), "\n") {
			var m map[string]any
			if err := json.Unmarshal([]byte(l), &m); err != nil {
				t.Fatalf("%v: not JSON: %q", tc.args, l)
			}
			if m["time"] == nil || m["level"] == nil {
				t.Errorf("%v: missing time/level: %s", tc.args, l)
			}
			down = down || m["msg"] == "probe.down"
			cycle = cycle || m["msg"] == "probe cycle"
		}
		if !down || cycle != tc.up {
			t.Errorf("%v: down=%v cycle=%v\n%s", tc.args, down, cycle, stderr)
		}
	}
}

func TestLogFormatEnv(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer up.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"`+api.URL+`","probes":[{"name":"a","service_id":1,"url":"`+up.URL+`"}]}`)
	base := []string{"-once", "-retries", "0", "-config", cfg}
	for _, tc := range []struct {
		name     string
		args     []string
		env      string
		code     int
		wantJSON bool
		errHas   string
	}{
		{"env json", nil, "json", 0, true, ""},
		{"env JSON padded", nil, "  JSON ", 0, true, ""},
		{"env blank", nil, "  ", 0, false, ""},
		{"env bogus", nil, "bogus", 2, false, `probe: PROBE_LOG_FORMAT: invalid value "bogus"`},
		{"flag text beats env json", []string{"-log-format", "text"}, "json", 0, false, ""},
		{"flag json beats bad env", []string{"-log-format", "json"}, "bogus", 0, true, ""},
		{"bad flag with valid env", []string{"-log-format", "bogus"}, "json", 2, false, `probe: -log-format: invalid value "bogus"`},
	} {
		code, _, stderr := runCapturedEnv(t, append(append([]string{}, tc.args...), base...), map[string]string{"PROBE_LOG_FORMAT": tc.env})
		if code != tc.code || !strings.Contains(stderr, tc.errHas) {
			t.Errorf("%s: exit %d stderr %q", tc.name, code, stderr)
			continue
		}
		if tc.code != 0 {
			continue
		}
		for _, l := range strings.Split(strings.TrimSpace(stderr), "\n") {
			if json.Valid([]byte(l)) != tc.wantJSON {
				t.Errorf("%s: wantJSON=%v line %q", tc.name, tc.wantJSON, l)
			}
		}
	}
}

func TestDryRunFlag(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	var posts atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { posts.Add(1); w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	env := func(u string) func(string) string {
		return func(k string) string {
			if k == "TIDEPOOL_API_URL" {
				return u
			}
			return ""
		}
	}
	// Without the flag an unreachable API fails the run; with it nothing is sent.
	if c := run([]string{"-once", "-config", cfg}, env("http://127.0.0.1:1"), io.Discard); c != 1 {
		t.Fatalf("no dry-run: exit %d, want 1", c)
	}
	var out bytes.Buffer
	var code int
	logs := captureStderr(t, func() {
		code = run([]string{"-once", "-dry-run", "-json", "-config", cfg}, env("http://127.0.0.1:1"), &out)
	})
	if code != 0 {
		t.Fatalf("dry-run: exit %d, want 0", code)
	}
	if !strings.Contains(logs, "reported=false") || strings.Contains(logs, "report failed") {
		t.Fatalf("logs: %s", logs)
	}
	if !strings.Contains(out.String(), `"probe":"a"`) {
		t.Fatalf("stdout %q", out.String())
	}
	if c := run([]string{"-once", "-dry-run", "-config", cfg}, env(api.URL), io.Discard); c != 0 || posts.Load() != 0 {
		t.Fatalf("exit %d, posts %d", c, posts.Load())
	}
}

func TestPerProbeRetriesOverrunWarning(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	// Default interval 30s, timeout 5s: the warning needs retries >= 6.
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[`+
		`{"name":"many","service_id":1,"url":"`+target.URL+`/a","retries":7},`+
		`{"name":"none","service_id":1,"url":"`+target.URL+`/b","retries":0},`+
		`{"name":"global","service_id":1,"url":"`+target.URL+`/c"}]}`)
	old := os.Stderr
	r, w, _ := os.Pipe()
	os.Stderr = w
	done := make(chan int)
	go func() {
		done <- run([]string{"-config", cfg, "-retries", "9"}, func(string) string { return "" }, io.Discard)
	}()
	time.Sleep(500 * time.Millisecond)
	p, _ := os.FindProcess(os.Getpid())
	p.Signal(syscall.SIGTERM)
	<-done
	w.Close()
	os.Stderr = old
	b, _ := io.ReadAll(r)
	var warns []string
	for _, l := range strings.Split(string(b), "\n") {
		if strings.Contains(l, "retries may overrun the interval") {
			warns = append(warns, l)
		}
	}
	if len(warns) != 2 || !strings.Contains(warns[0], "probe=many") || !strings.Contains(warns[0], "retries=7") ||
		!strings.Contains(warns[1], "probe=global") || !strings.Contains(warns[1], "retries=9") {
		t.Fatalf("warnings %q; stderr: %s", warns, b)
	}
	if !strings.Contains(string(b), "probe=none") || !strings.Contains(string(b), "retries=0") {
		t.Fatalf("per-probe line lacks effective retries: %s", b)
	}
}

func TestEnvDryRun(t *testing.T) {
	mk := func(v string) func(string) string { return func(string) string { return v } }
	for _, tc := range []struct {
		name     string
		explicit map[string]bool
		cur      bool
		env      string
		want     bool
		err      string
	}{
		{"unset", nil, false, "", false, ""},
		{"blank", nil, false, "  ", false, ""},
		{"true", nil, false, "true", true, ""},
		{"false", nil, true, "false", false, ""},
		{"trimmed", nil, false, " true ", true, ""},
		{"flag true wins", map[string]bool{"dry-run": true}, true, "false", true, ""},
		{"flag false wins", map[string]bool{"dry-run": true}, false, "true", false, ""},
		{"bad ignored under flag", map[string]bool{"dry-run": true}, true, "x", true, ""},
		{"TRUE", nil, false, "TRUE", false, `PROBE_DRY_RUN: invalid value "TRUE"`},
		{"1", nil, false, "1", false, `PROBE_DRY_RUN: invalid value "1"`},
		{"yes", nil, false, "yes", false, `PROBE_DRY_RUN: invalid value "yes"`},
	} {
		got, err := envDryRun(tc.explicit, tc.cur, mk(tc.env))
		if tc.err != "" {
			if err == nil || err.Error() != tc.err {
				t.Fatalf("%s: err %v, want %q", tc.name, err, tc.err)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Fatalf("%s: got %v, %v; want %v", tc.name, got, err, tc.want)
		}
	}
}

func TestDryRunEnv(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer target.Close()
	var posts atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { posts.Add(1); w.WriteHeader(201) }))
	defer api.Close()
	cfg := writeCfg(t, `{"api_url":"http://unused","probes":[{"name":"a","service_id":1,"url":"`+target.URL+`"}]}`)
	env := func(dry string) func(string) string {
		return func(k string) string {
			switch k {
			case "TIDEPOOL_API_URL":
				return api.URL
			case "PROBE_DRY_RUN":
				return dry
			}
			return ""
		}
	}
	if c := run([]string{"-once", "-config", cfg}, env("true"), io.Discard); c != 0 || posts.Load() != 0 {
		t.Fatalf("env true: exit %d, posts %d", c, posts.Load())
	}
	if c := run([]string{"-once", "-config", cfg}, env("false"), io.Discard); c != 0 || posts.Load() == 0 {
		t.Fatalf("env false: exit %d, posts %d", c, posts.Load())
	}
	if c := run([]string{"-once", "-config", cfg}, env("bogus"), io.Discard); c != 2 {
		t.Fatalf("env bogus: exit %d, want 2", c)
	}
}
