package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

const good = `{"api_url":"http://api:3000","probes":[{"name":"a","service_id":1,"url":"http://x/health"}]}`

func TestDefaultsAndEnvOverride(t *testing.T) {
	c, err := Parse([]byte(good), env(map[string]string{"TIDEPOOL_API_URL": "http://other:1/"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.APIURL != "http://other:1" || c.IntervalSeconds != 30 || c.BatchSize != 100 ||
		c.Probes[0].TimeoutSeconds != 5 || c.Probes[0].ExpectedStatus != 0 {
		t.Fatalf("unexpected config: %+v", c)
	}
}

func TestValidation(t *testing.T) {
	probe := func(f string) string {
		return `{"api_url":"http://a","probes":[` + f + `]}`
	}
	cases := []struct{ name, json, want string }{
		{"no api url", `{"probes":[{"name":"a","service_id":1,"url":"http://x"}]}`, "api_url is required"},
		{"bad api url", `{"api_url":"ftp://a","probes":[{"name":"a","service_id":1,"url":"http://x"}]}`, "api_url"},
		{"no probes", `{"api_url":"http://a","probes":[]}`, "at least one probe"},
		{"empty name", probe(`{"name":"  ","service_id":1,"url":"http://x"}`), "name is required"},
		{"dup name", probe(`{"name":"a","service_id":1,"url":"http://x"},{"name":"a","service_id":2,"url":"http://x"}`), "duplicate name"},
		{"service id", probe(`{"name":"a","service_id":0,"url":"http://x"}`), "service_id must be > 0"},
		{"bad url", probe(`{"name":"a","service_id":1,"url":"file:///etc"}`), "url"},
		{"negative interval", `{"api_url":"http://a","interval_seconds":-1,"probes":[{"name":"a","service_id":1,"url":"http://x"}]}`, "interval_seconds"},
		{"negative timeout", probe(`{"name":"a","service_id":1,"url":"http://x","timeout_seconds":-2}`), "timeout_seconds"},
		{"bad expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":700}`), "expected_status"},
		{"big batch", `{"api_url":"http://a","batch_size":101,"probes":[{"name":"a","service_id":1,"url":"http://x"}]}`, "batch_size"},
		{"unknown field", `{"api_url":"http://a","bogus":1,"probes":[]}`, "bogus"},
		{"bad json", `{`, "parse config"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse([]byte(tc.json), env(nil))
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestLoad(t *testing.T) {
	if _, err := Load("", env(nil)); err == nil {
		t.Fatal("want error for empty path")
	}
	if _, err := Load(filepath.Join(t.TempDir(), "nope.json"), env(nil)); err == nil {
		t.Fatal("want error for missing file")
	}
	p := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(p, []byte(good), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(p, env(nil)); err != nil {
		t.Fatal(err)
	}
}

func TestTimeoutVsInterval(t *testing.T) {
	cfg := func(interval, timeout string) string {
		return `{"api_url":"http://a",` + interval + `"probes":[{"name":"slowpoke","service_id":1,"url":"http://x",` + timeout + `"expected_status":200}]}`
	}
	_, err := Parse([]byte(cfg(`"interval_seconds":10,`, `"timeout_seconds":11,`)), env(nil))
	if err == nil {
		t.Fatal("timeout > interval must be rejected")
	}
	for _, want := range []string{"slowpoke", "(11)", "(10)", "timeout_seconds", "interval_seconds"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("message %q lacks %q", err, want)
		}
	}
	if _, err := Parse([]byte(cfg(`"interval_seconds":10,`, `"timeout_seconds":10,`)), env(nil)); err != nil {
		t.Fatalf("equal must be accepted: %v", err)
	}
	// defaults apply: interval 30, timeout 5; a 31s timeout exceeds the default interval.
	if _, err := Parse([]byte(cfg(``, `"timeout_seconds":31,`)), env(nil)); err == nil {
		t.Fatal("timeout above default interval must be rejected")
	}
	if _, err := Parse([]byte(cfg(`"interval_seconds":3,`, ``)), env(nil)); err == nil {
		t.Fatal("default timeout 5 above interval 3 must be rejected")
	}
}
