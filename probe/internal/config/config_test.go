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

func TestResolve(t *testing.T) {
	file := filepath.Join(t.TempDir(), "c.json")
	fileCfg := strings.Replace(good, "http://api:3000", "http://from-file", 1)
	if err := os.WriteFile(file, []byte(fileCfg), 0o600); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		path    string
		flagSet bool
		env     map[string]string
		api     string
		source  string
		errHas  []string
	}{
		{"json only", "", false, map[string]string{"PROBE_CONFIG_JSON": good}, "http://api:3000", "env:PROBE_CONFIG_JSON", nil},
		{"file only via env", "", false, map[string]string{"PROBE_CONFIG": file}, "http://from-file", "file:" + file, nil},
		{"json beats PROBE_CONFIG", "", false, map[string]string{"PROBE_CONFIG_JSON": good, "PROBE_CONFIG": "/nonexistent"}, "http://api:3000", "env:PROBE_CONFIG_JSON", nil},
		{"flag beats json", file, true, map[string]string{"PROBE_CONFIG_JSON": good}, "http://from-file", "file:" + file, nil},
		{"blank json falls to file", "", false, map[string]string{"PROBE_CONFIG_JSON": " \n", "PROBE_CONFIG": file}, "http://from-file", "file:" + file, nil},
		{"blank json, no file", "", false, map[string]string{"PROBE_CONFIG_JSON": " "}, "", "", []string{"no config file", "PROBE_CONFIG_JSON"}},
		{"invalid json no fallback", "", false, map[string]string{"PROBE_CONFIG_JSON": "{", "PROBE_CONFIG": file}, "", "", []string{"PROBE_CONFIG_JSON: parse config:"}},
		{"validation all reported", "", false, map[string]string{"PROBE_CONFIG_JSON": `{"api_url":"http://a","batch_size":500,"probes":[]}`}, "", "", []string{"PROBE_CONFIG_JSON: invalid config:", "batch_size must be <= 100", "at least one probe"}},
		{"api url override", "", false, map[string]string{"PROBE_CONFIG_JSON": good, "TIDEPOOL_API_URL": "http://override"}, "http://override", "env:PROBE_CONFIG_JSON", nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg, src, err := Resolve(tc.path, tc.flagSet, env(tc.env))
			if tc.errHas != nil {
				if err == nil {
					t.Fatal("expected error")
				}
				for _, s := range tc.errHas {
					if !strings.Contains(err.Error(), s) {
						t.Errorf("error %q missing %q", err, s)
					}
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.APIURL != tc.api || src != tc.source {
				t.Errorf("got api=%q source=%q", cfg.APIURL, src)
			}
		})
	}
}

func TestPerProbeInterval(t *testing.T) {
	c, err := Parse([]byte(`{"api_url":"http://a","interval_seconds":30,"probes":[
		{"name":"a","service_id":1,"url":"http://x"},
		{"name":"b","service_id":1,"url":"http://x","interval_seconds":20}]}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	if c.EffectiveInterval(c.Probes[0]) != 30 || c.EffectiveInterval(c.Probes[1]) != 20 {
		t.Fatalf("intervals %v", c.Probes)
	}
	if c.TickSeconds() != 10 {
		t.Fatalf("tick %d, want 10", c.TickSeconds())
	}
}

func TestPerProbeIntervalInvalid(t *testing.T) {
	_, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","interval_seconds":-1}]}`), nil)
	if err == nil || !strings.Contains(err.Error(), "probes[0] (a): interval_seconds must be > 0") {
		t.Fatalf("err %v", err)
	}
	_, err = Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","interval_seconds":3,"timeout_seconds":5}]}`), nil)
	if err == nil || !strings.Contains(err.Error(), "probes[0] (a): timeout_seconds (5) must be <= interval_seconds (3)") {
		t.Fatalf("err %v", err)
	}
}

func TestBodyContains(t *testing.T) {
	c, err := Parse([]byte(`{"api_url":"http://a","probes":[
		{"name":"a","service_id":1,"url":"http://x","body_contains":" \"status\":\"ok\" "},
		{"name":"b","service_id":1,"url":"http://x"}]}`), env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if got := c.Probes[0].BodyContains; got != ` "status":"ok" ` {
		t.Fatalf("body_contains = %q, want it untrimmed", got)
	}
	if c.Probes[1].BodyContains != "" {
		t.Fatalf("omitted body_contains = %q, want empty", c.Probes[1].BodyContains)
	}
	_, err = Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","body_contain":"ok"}]}`), env(nil))
	if err == nil || !strings.Contains(err.Error(), "body_contain") {
		t.Fatalf("want unknown-field error, got %v", err)
	}
}
