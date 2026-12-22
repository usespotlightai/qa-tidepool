package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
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
		c.Probes[0].TimeoutSeconds != 5 || c.Probes[0].ExpectedStatus != nil {
		t.Fatalf("unexpected config: %+v", c)
	}
}

func TestTopLevelTimeout(t *testing.T) {
	p := func(extra string) string {
		return `{"api_url":"http://a",` + extra + `}`
	}
	two := `"probes":[{"name":"a","service_id":1,"url":"http://x"},{"name":"b","service_id":2,"url":"http://x","timeout_seconds":3}]`
	for _, tc := range []struct {
		name, json string
		a, b       int
	}{
		{"inherit", p(`"timeout_seconds":10,` + two), 10, 3},
		{"absent", p(two), 5, 3},
		{"zero", p(`"timeout_seconds":0,` + two), 5, 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Parse([]byte(tc.json), env(nil))
			if err != nil {
				t.Fatal(err)
			}
			if c.Probes[0].TimeoutSeconds != tc.a || c.Probes[1].TimeoutSeconds != tc.b {
				t.Fatalf("got %d, %d", c.Probes[0].TimeoutSeconds, c.Probes[1].TimeoutSeconds)
			}
		})
	}

	t.Run("negative reported once", func(t *testing.T) {
		_, err := Parse([]byte(p(`"timeout_seconds":-1,"probes":[{"name":"a","service_id":1,"url":"http://x"},{"name":"b","service_id":2,"url":"http://x"},{"name":"c","service_id":3,"url":"http://x"}]`)), env(nil))
		if err == nil || strings.Count(err.Error(), "timeout_seconds") != 1 || !strings.Contains(err.Error(), "timeout_seconds must be > 0") {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("inherited above short interval", func(t *testing.T) {
		j := p(`"timeout_seconds":20,"interval_seconds":30,"probes":[{"name":"a","service_id":1,"url":"http://x","interval_seconds":10}]`)
		_, err := Parse([]byte(j), env(nil))
		if err == nil || !strings.Contains(err.Error(), "probes[0] (a): timeout_seconds (20, from config) must be <= interval_seconds (10)") {
			t.Fatalf("got %v", err)
		}
		j = p(`"timeout_seconds":20,"interval_seconds":30,"probes":[{"name":"a","service_id":1,"url":"http://x","interval_seconds":10,"timeout_seconds":5}]`)
		if _, err := Parse([]byte(j), env(nil)); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("above global interval but probes override interval", func(t *testing.T) {
		j := p(`"timeout_seconds":20,"interval_seconds":10,"probes":[{"name":"a","service_id":1,"url":"http://x","interval_seconds":20},{"name":"b","service_id":2,"url":"http://x","interval_seconds":60}]`)
		if _, err := Parse([]byte(j), env(nil)); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("max_latency_ms uses inherited", func(t *testing.T) {
		j := p(`"timeout_seconds":10,"probes":[{"name":"a","service_id":1,"url":"http://x","max_latency_ms":9000}]`)
		if _, err := Parse([]byte(j), env(nil)); err != nil {
			t.Fatal(err)
		}
	})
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
		{"empty expected list", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":[]}`), "probes[0] (a): expected_status must not be an empty list"},
		{"bad code in expected list", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":[200,700]}`), "probes[0] (a): expected_status must be 100-599, got 700"},
		{"zero in expected list", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":[0]}`), "probes[0] (a): expected_status must be 100-599, got 0"},
		{"low code in expected list", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":[99]}`), "probes[0] (a): expected_status must be 100-599, got 99"},
		{"bad single expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":700}`), "probes[0] (a): expected_status must be 100-599, got 700"},
		{"max_redirects negative", probe(`{"name":"a","service_id":1,"url":"http://x","max_redirects":-1}`), "probes[0] (a): max_redirects must be 0-20, got -1"},
		{"max_redirects too high", probe(`{"name":"a","service_id":1,"url":"http://x","max_redirects":21}`), "probes[0] (a): max_redirects must be 0-20, got 21"},
		{"max_redirects float", probe(`{"name":"a","service_id":1,"url":"http://x","max_redirects":1.5}`), "parse config"},
		{"max_redirects string", probe(`{"name":"a","service_id":1,"url":"http://x","max_redirects":"3"}`), "parse config"},
		{"string expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":"200"}`), "parse config"},
		{"string in expected list", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":["200"]}`), "parse config"},
		{"fractional expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":200.5}`), "parse config"},
		{"null expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":null}`), "parse config"},
		{"object expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":{}}`), "parse config"},
		{"bool in expected list", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":["2xx",true]}`), "parse config"},
		{"spaced string expected", probe(`{"name":"a","service_id":1,"url":"http://x","expected_status":" 200 "}`), "parse config"},
		{"big batch", `{"api_url":"http://a","batch_size":101,"probes":[{"name":"a","service_id":1,"url":"http://x"}]}`, "batch_size"},
		{"unknown field", `{"api_url":"http://a","bogus":1,"probes":[]}`, "bogus"},
		{"bad json", `{`, "parse config"},
		{"method lowercase", probe(`{"name":"a","service_id":1,"url":"http://x","method":"get"}`), "method must be GET or HEAD"},
		{"method invalid", probe(`{"name":"a","service_id":1,"url":"http://x","method":"POST"}`), "method must be GET or HEAD"},
		{"method HEAD with body_contains", probe(`{"name":"a","service_id":1,"url":"http://x","method":"HEAD","body_contains":"ok"}`), "body_contains cannot be used with method HEAD"},
		{"method HEAD with body_not_contains", probe(`{"name":"a","service_id":1,"url":"http://x","method":"HEAD","body_not_contains":"error"}`), "body_not_contains cannot be used with method HEAD"},
		{"userinfo user:pass", probe(`{"name":"a","service_id":1,"url":"https://user:pass@host"}`), "must not contain credentials"},
		{"userinfo user only", probe(`{"name":"a","service_id":1,"url":"https://user@host"}`), "must not contain credentials"},
		{"userinfo pass only", probe(`{"name":"a","service_id":1,"url":"https://:pass@host"}`), "must not contain credentials"},
		{"ftp scheme with userinfo", probe(`{"name":"a","service_id":1,"url":"ftp://user:secret@host"}`), "must not contain credentials"},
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

func TestExpectedStatusInvalidRanges(t *testing.T) {
	for _, bad := range []string{`"6xx"`, `"0xx"`, `"2XX"`, `"299-200"`, `"99-200"`, `"200-600"`, `"2x"`, `""`, `"200-"`, `"-200-299"`, `"+200-299"`, `"abc"`} {
		t.Run(bad, func(t *testing.T) {
			_, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":0,"url":"http://x","expected_status":[200,`+bad+`]}]}`), env(nil))
			if err == nil {
				t.Fatal("want error")
			}
			// The bad range is listed with the probe's other problems.
			for _, want := range []string{
				"probes[0] (a): service_id must be > 0",
				`probes[0] (a): expected_status ` + bad + ` is not a valid range (use "2xx" or "200-299", codes 100-599, low to high)`,
			} {
				if !strings.Contains(err.Error(), want) {
					t.Fatalf("want %q in %v", want, err)
				}
			}
		})
	}
}

func TestDuplicateURLsRangeForms(t *testing.T) {
	cases := []struct {
		a, b string
		dup  bool
	}{
		{`"2xx"`, `"200-299"`, true},
		{`"2xx"`, `["2xx"]`, true},
		{`"2xx"`, `"3xx"`, false},
		{`"2xx"`, `[200, "2xx"]`, false},
	}
	for _, tc := range cases {
		t.Run(tc.a+" "+tc.b, func(t *testing.T) {
			c, err := Parse([]byte(`{"api_url":"http://a","probes":[`+
				`{"name":"a","service_id":1,"url":"http://x","expected_status":`+tc.a+`},`+
				`{"name":"b","service_id":1,"url":"http://x","expected_status":`+tc.b+`}]}`), env(nil))
			if err != nil {
				t.Fatal(err)
			}
			if got := len(c.DuplicateURLs()) == 1; got != tc.dup {
				t.Fatalf("duplicate %v, want %v", got, tc.dup)
			}
		})
	}
}

func TestStatusSetMatchesAndString(t *testing.T) {
	cases := []struct {
		json, label string
		in, out     []int
	}{
		{`0`, "2xx", []int{200, 299}, []int{199, 300}},
		{`"2xx"`, "2xx", []int{200, 250, 299}, []int{199, 300}},
		{`"200-299"`, "2xx", []int{200, 299}, []int{199, 300}},
		{`"200-204"`, "200-204", []int{200, 204}, []int{199, 205}},
		{`[404, "5xx"]`, "404,5xx", []int{404, 500, 599}, []int{200, 403, 405, 499}},
		{`[200, 204]`, "200,204", []int{200, 204}, []int{201}},
	}
	for _, tc := range cases {
		t.Run(tc.json, func(t *testing.T) {
			var s StatusSet
			if err := json.Unmarshal([]byte(tc.json), &s); err != nil {
				t.Fatal(err)
			}
			if s.String() != tc.label {
				t.Fatalf("label %q, want %q", s.String(), tc.label)
			}
			for _, c := range tc.in {
				if !s.Matches(c) {
					t.Errorf("%d not matched", c)
				}
			}
			for _, c := range tc.out {
				if s.Matches(c) {
					t.Errorf("%d matched", c)
				}
			}
		})
	}
	if (StatusSet{{Bad: `"6xx"`}}).Matches(600) {
		t.Fatal("bad range matched")
	}
}

func TestUserinfoRejectionDetails(t *testing.T) {
	cases := []struct {
		name, url, password string
	}{
		{"user:pass", "https://user:password123@host", "password123"},
		{"user only", "https://myuser@host", "myuser"},
		{"pass only", "https://:secretpass@host", "secretpass"},
		{"ftp with secret", "ftp://ftpuser:ftppassword@host", "ftppassword"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			json := fmt.Sprintf(`{"api_url":"http://a","probes":[{"name":"testprobe","service_id":1,"url":"%s"}]}`, tc.url)
			_, err := Parse([]byte(json), env(nil))
			if err == nil {
				t.Fatal("want error for userinfo")
			}
			errMsg := err.Error()
			if !strings.Contains(errMsg, "must not contain credentials") {
				t.Fatalf("error missing 'must not contain credentials': %q", errMsg)
			}
			if !strings.Contains(errMsg, "probes[0] (testprobe)") {
				t.Fatalf("error missing probe label 'probes[0] (testprobe)': %q", errMsg)
			}
			if strings.Contains(errMsg, tc.password) {
				t.Fatalf("error contains actual password: %q", errMsg)
			}
		})
	}
}

func TestQueryParamWithAtSign(t *testing.T) {
	json := `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://host/path?x=a@b"}]}`
	c, err := Parse([]byte(json), env(nil))
	if err != nil {
		t.Fatalf("want to accept @ in query param, got error: %v", err)
	}
	if c.Probes[0].URL != "http://host/path?x=a@b" {
		t.Fatalf("url changed: %q", c.Probes[0].URL)
	}
}

func TestValidURLWithoutUserinfo(t *testing.T) {
	json := `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"https://host/path"}]}`
	c, err := Parse([]byte(json), env(nil))
	if err != nil {
		t.Fatalf("want to accept valid URL without userinfo, got error: %v", err)
	}
	if len(c.Probes) != 1 || c.Probes[0].URL != "https://host/path" {
		t.Fatalf("unexpected config: %+v", c)
	}
}

func TestFTPWithUserinfoErrorDoesNotLeakPassword(t *testing.T) {
	json := `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"ftp://ftpuser:ftpsecret123@host"}]}`
	_, err := Parse([]byte(json), env(nil))
	if err == nil || !strings.Contains(err.Error(), "must not contain credentials") {
		t.Fatalf("want userinfo rejection, got: %v", err)
	}
	if strings.Contains(err.Error(), "ftpsecret123") {
		t.Fatalf("error leaks password: %q", err)
	}
}

func TestExpectedStatusForms(t *testing.T) {
	cases := []struct {
		name, field string
		want        StatusSet
	}{
		{"absent", ``, nil},
		{"zero", `,"expected_status":0`, nil},
		{"single", `,"expected_status":200`, Codes(200)},
		{"list", `,"expected_status":[200, 204]`, Codes(200, 204)},
		{"one-item list", `,"expected_status":[204]`, Codes(204)},
		{"2xx", `,"expected_status":"2xx"`, StatusSet{{Lo: 200, Hi: 299}}},
		{"3xx", `,"expected_status":"3xx"`, StatusSet{{Lo: 300, Hi: 399}}},
		{"1xx and 5xx", `,"expected_status":["1xx","5xx"]`, StatusSet{{Lo: 100, Hi: 199}, {Lo: 500, Hi: 599}}},
		{"span", `,"expected_status":"200-299"`, StatusSet{{Lo: 200, Hi: 299}}},
		{"span with spaces", `,"expected_status":" 200 - 299 "`, StatusSet{{Lo: 200, Hi: 299}}},
		{"one-code span", `,"expected_status":"200-200"`, StatusSet{{Lo: 200, Hi: 200}}},
		{"range then code", `,"expected_status":["2xx", 404]`, StatusSet{{Lo: 200, Hi: 299}, {Lo: 404, Hi: 404}}},
		{"code then span", `,"expected_status":[200, "300-399"]`, StatusSet{{Lo: 200, Hi: 200}, {Lo: 300, Hi: 399}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"`+tc.field+`}]}`), nil)
			if err != nil {
				t.Fatal(err)
			}
			if got := c.Probes[0].ExpectedStatus; !slices.Equal(got, tc.want) || (got == nil) != (tc.want == nil) {
				t.Fatalf("got %#v, want %#v", got, tc.want)
			}
		})
	}
}

func TestMethodForms(t *testing.T) {
	cases := []struct {
		name, field string
		want        string
	}{
		{"absent", ``, "GET"},
		{"GET", `,"method":"GET"`, "GET"},
		{"HEAD", `,"method":"HEAD"`, "HEAD"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"`+tc.field+`}]}`), nil)
			if err != nil {
				t.Fatal(err)
			}
			if got := c.Probes[0].EffectiveMethod(); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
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

func TestResolveReaderStdin(t *testing.T) {
	file := filepath.Join(t.TempDir(), "c.json")
	fileCfg := strings.Replace(good, "http://api:3000", "http://from-file", 1)
	if err := os.WriteFile(file, []byte(fileCfg), 0o600); err != nil {
		t.Fatal(err)
	}
	stdinCfg := strings.Replace(good, "http://api:3000", "http://from-stdin", 1)
	tests := []struct {
		name   string
		stdin  string
		env    map[string]string
		api    string
		errHas []string
	}{
		{"valid", stdinCfg, nil, "http://from-stdin", nil},
		{"beats env json and file", stdinCfg, map[string]string{"PROBE_CONFIG_JSON": good, "PROBE_CONFIG": file}, "http://from-stdin", nil},
		{"empty no fallback", "", map[string]string{"PROBE_CONFIG_JSON": good, "PROBE_CONFIG": file}, "", []string{"stdin: config is empty"}},
		{"blank no fallback", " \n\t", map[string]string{"PROBE_CONFIG_JSON": good}, "", []string{"stdin: config is empty"}},
		{"invalid json", "{", nil, "", []string{"stdin: parse config:"}},
		{"trailing data", stdinCfg + " SECRET", nil, "", []string{"stdin: parse config:", "unexpected data"}},
		{"validation", `{"api_url":"http://a","batch_size":500,"probes":[]}`, nil, "", []string{"stdin: invalid config:", "batch_size must be <= 100", "at least one probe"}},
		{"api url override", stdinCfg, map[string]string{"TIDEPOOL_API_URL": "http://override"}, "http://override", nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg, src, err := ResolveReader("-", true, env(tc.env), strings.NewReader(tc.stdin))
			if src != "stdin" {
				t.Errorf("source = %q, want stdin", src)
			}
			if tc.errHas != nil {
				if err == nil {
					t.Fatal("expected error")
				}
				for _, s := range tc.errHas {
					if !strings.Contains(err.Error(), s) {
						t.Errorf("error %q missing %q", err, s)
					}
				}
				if strings.Contains(err.Error(), "SECRET") {
					t.Errorf("error echoes the body: %q", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.APIURL != tc.api {
				t.Errorf("got api=%q, want %q", cfg.APIURL, tc.api)
			}
		})
	}
	// Stdin is only read for -config -: a path, or no flag, ignores it.
	cfg, src, err := ResolveReader(file, true, env(nil), strings.NewReader(stdinCfg))
	if err != nil || src != "file:"+file || cfg.APIURL != "http://from-file" {
		t.Errorf("file flag: api=%v source=%q err=%v", cfg, src, err)
	}
	cfg, src, err = ResolveReader("", false, env(map[string]string{"PROBE_CONFIG_JSON": good}), strings.NewReader(stdinCfg))
	if err != nil || src != "env:PROBE_CONFIG_JSON" || cfg.APIURL != "http://api:3000" {
		t.Errorf("no flag: api=%v source=%q err=%v", cfg, src, err)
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

func TestWithInterval(t *testing.T) {
	for _, tc := range []struct{ name, json string }{
		{"over config value", `{"api_url":"http://a","interval_seconds":30,"probes":[{"name":"a","service_id":1,"url":"http://x"},{"name":"b","service_id":1,"url":"http://x","interval_seconds":20}]}`},
		{"over default", `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"},{"name":"b","service_id":1,"url":"http://x","interval_seconds":20}]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Parse([]byte(tc.json), nil, WithInterval(7))
			if err != nil {
				t.Fatal(err)
			}
			if c.IntervalSeconds != 7 || c.EffectiveInterval(c.Probes[0]) != 7 || c.EffectiveInterval(c.Probes[1]) != 20 {
				t.Fatalf("interval %d, probes %v", c.IntervalSeconds, c.Probes)
			}
		})
	}
	// The override is validated like a config value: an inherited 5s timeout exceeds 1s.
	_, err := Parse([]byte(`{"api_url":"http://a","interval_seconds":30,"probes":[{"name":"a","service_id":1,"url":"http://x"}]}`), nil, WithInterval(1))
	if err == nil || !strings.Contains(err.Error(), "probes[0] (a): timeout_seconds (5, from config) must be <= interval_seconds (1)") {
		t.Fatalf("err %v", err)
	}
	// A probe with its own interval is untouched by the override.
	if _, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","interval_seconds":10}]}`), nil, WithInterval(1)); err != nil {
		t.Fatalf("own interval: %v", err)
	}
}

func TestWithIntervalLoadAndResolve(t *testing.T) {
	path := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(path, []byte(good), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path, nil, WithInterval(9))
	if err != nil || c.IntervalSeconds != 9 {
		t.Fatalf("Load: %v %v", c, err)
	}
	c, _, err = Resolve(path, true, nil, WithInterval(9))
	if err != nil || c.IntervalSeconds != 9 {
		t.Fatalf("Resolve file: %v %v", c, err)
	}
	c, _, err = Resolve("", false, env(map[string]string{"PROBE_CONFIG_JSON": good}), WithInterval(9))
	if err != nil || c.IntervalSeconds != 9 {
		t.Fatalf("Resolve env json: %v %v", c, err)
	}
	c, src, err := ResolveReader("-", true, nil, strings.NewReader(good), WithInterval(9))
	if err != nil || src != "stdin" || c.IntervalSeconds != 9 {
		t.Fatalf("ResolveReader stdin: %v %q %v", c, src, err)
	}
	_, _, err = ResolveReader("-", true, nil, strings.NewReader(good), WithInterval(1))
	if err == nil || !strings.Contains(err.Error(), "stdin: invalid config:") || !strings.Contains(err.Error(), "from config) must be <= interval_seconds (1)") {
		t.Fatalf("ResolveReader stdin WithInterval(1): want timeout error, got %v", err)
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

func TestBodyNotContains(t *testing.T) {
	c, err := Parse([]byte(`{"api_url":"http://a","probes":[
		{"name":"a","service_id":1,"url":"http://x","body_not_contains":" maintenance mode "},
		{"name":"b","service_id":1,"url":"http://x"}]}`), env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if got := c.Probes[0].BodyNotContains; got != ` maintenance mode ` {
		t.Fatalf("body_not_contains = %q, want it untrimmed", got)
	}
	if c.Probes[1].BodyNotContains != "" {
		t.Fatalf("omitted body_not_contains = %q, want empty", c.Probes[1].BodyNotContains)
	}
	_, err = Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","body_not_contain":"ok"}]}`), env(nil))
	if err == nil || !strings.Contains(err.Error(), "body_not_contain") {
		t.Fatalf("want unknown-field error, got %v", err)
	}
}

func TestDuplicateURLs(t *testing.T) {
	type pair struct{ first, second string }
	p := func(name string, svc int, u string, status StatusSet) Probe {
		return Probe{Name: name, ServiceID: svc, URL: u, ExpectedStatus: status}
	}
	pm := func(name string, svc int, u string, status StatusSet, method string) Probe {
		return Probe{Name: name, ServiceID: svc, URL: u, ExpectedStatus: status, Method: method}
	}
	cases := []struct {
		name   string
		probes []Probe
		want   []pair
	}{
		{"exact", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/health", nil)}, []pair{{"a", "b"}}},
		{"case", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "HTTP://X/health", nil)}, []pair{{"a", "b"}}},
		{"trailing slash", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/health/", nil)}, []pair{{"a", "b"}}},
		{"root slash", []Probe{p("a", 1, "http://x", nil), p("b", 1, "http://x/", nil)}, []pair{{"a", "b"}}},
		{"http default port", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x:80/health", nil)}, []pair{{"a", "b"}}},
		{"https default port", []Probe{p("a", 1, "https://x:443/health", nil), p("b", 1, "https://x/health", nil)}, []pair{{"a", "b"}}},
		{"fragment", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/health#top", nil)}, []pair{{"a", "b"}}},
		{"other port", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x:443/health", nil)}, nil},
		{"other service", []Probe{p("a", 1, "http://x/health", nil), p("b", 2, "http://x/health", nil)}, nil},
		{"other path", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/ready", nil)}, nil},
		{"path case", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/Health", nil)}, nil},
		{"other query", []Probe{p("a", 1, "http://x/health?a=1", nil), p("b", 1, "http://x/health?a=2", nil)}, nil},
		{"other expected_status", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/health", Codes(418))}, nil},
		{"same list other order", []Probe{p("a", 1, "http://x/health", Codes(200, 204)), p("b", 1, "http://x/health", Codes(204, 200, 204))}, []pair{{"a", "b"}}},
		{"other list", []Probe{p("a", 1, "http://x/health", Codes(200, 204)), p("b", 1, "http://x/health", Codes(200))}, nil},
		{"2xx and 200-299", []Probe{p("a", 1, "http://x/health", StatusSet{{Lo: 200, Hi: 299}}), p("b", 1, "http://x/health", StatusSet{{Lo: 200, Hi: 299}, {Lo: 200, Hi: 299}})}, []pair{{"a", "b"}}},
		{"2xx and 3xx", []Probe{p("a", 1, "http://x/health", StatusSet{{Lo: 200, Hi: 299}}), p("b", 1, "http://x/health", StatusSet{{Lo: 300, Hi: 399}})}, nil},
		{"code and range not merged", []Probe{p("a", 1, "http://x/health", StatusSet{{Lo: 200, Hi: 299}}), p("b", 1, "http://x/health", StatusSet{{Lo: 200, Hi: 200}, {Lo: 200, Hi: 299}})}, nil},
		{"escaped path trailing slash", []Probe{p("a", 1, "http://x/a%2Fb", nil), p("b", 1, "http://x/a%2Fb/", nil)}, []pair{{"a", "b"}}},
		{"escaped vs unescaped slash", []Probe{p("a", 1, "http://x/a/b", nil), p("b", 1, "http://x/a%2Fb/", nil)}, nil},
		{"unparsable compared raw", []Probe{p("a", 1, "http://x/%zz", nil), p("b", 1, "http://x/%zz", nil), p("c", 1, "http://x/%zz/", nil)}, []pair{{"a", "b"}}},
		{"three", []Probe{p("a", 1, "http://x/health", nil), p("b", 1, "http://x/health", nil), p("c", 1, "http://x/health/", nil)}, []pair{{"a", "b"}, {"a", "c"}}},
		{"GET and HEAD different", []Probe{pm("a", 1, "http://x/health", nil, "GET"), pm("b", 1, "http://x/health", nil, "HEAD")}, nil},
		{"two HEAD same", []Probe{pm("a", 1, "http://x/health", nil, "HEAD"), pm("b", 1, "http://x/health", nil, "HEAD")}, []pair{{"a", "b"}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := &Config{Probes: tc.probes}
			var got []pair
			for _, d := range c.DuplicateURLs() {
				got = append(got, pair{d.First.Name, d.Second.Name})
			}
			if fmt.Sprint(got) != fmt.Sprint(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestParseAcceptsDuplicateURLs(t *testing.T) {
	js := `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x/h"},{"name":"b","service_id":1,"url":"http://x/h"}]}`
	c, err := Parse([]byte(js), env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if len(c.DuplicateURLs()) != 1 {
		t.Fatalf("duplicates: %+v", c.DuplicateURLs())
	}
}

func TestLogDuplicates(t *testing.T) {
	var buf bytes.Buffer
	c := &Config{Probes: []Probe{
		{Name: "a", ServiceID: 3, URL: "http://x/h"},
		{Name: "b", ServiceID: 3, URL: "http://X/h/"},
	}}
	LogDuplicates(c, slog.New(slog.NewTextHandler(&buf, nil)))
	out := buf.String()
	if strings.Count(out, "\n") != 1 || !strings.Contains(out, `level=WARN msg="duplicate probe url" probe=a duplicate=b service_id=3 url=http://X/h/`) {
		t.Fatalf("log: %q", out)
	}
}

func TestHeaders(t *testing.T) {
	cfg := func(h string) string {
		return `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","headers":` + h + `}]}`
	}
	c, err := Parse([]byte(cfg(`{"Host":"vhost.example","X-Token":"s3cr3t"}`)), nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := c.Probes[0].HeaderNames(); !slices.Equal(got, []string{"host", "x-token"}) {
		t.Fatalf("names %v", got)
	}
	const secret = "TOPSECRET"
	for name, tc := range map[string]struct{ h, want string }{
		"bad name":    {`{"Bad Name":"` + secret + `"}`, `invalid name "Bad Name"`},
		"empty value": {`{"X-A":""}`, "empty value"},
		"newline":     {`{"X-A":"` + secret + `\r\nX-B: 1"}`, "control characters"},
		"nul":         {`{"X-A":"` + secret + `\u0000"}`, "control characters"},
		"user-agent":  {`{"user-agent":"` + secret + `"}`, "cannot be set"},
		"content-len": {`{"Content-Length":"` + secret + `"}`, "cannot be set"},
		"duplicate":   {`{"Host":"` + secret + `","host":"` + secret + `"}`, "duplicate name"},
		"non-string":  {`{"X-A":` + secret[:0] + `12345}`, "cannot unmarshal"},
	} {
		_, err := Parse([]byte(cfg(tc.h)), nil)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err %v, want %q", name, err, tc.want)
			continue
		}
		if strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), "12345") {
			t.Errorf("%s: error leaks value: %v", name, err)
		}
	}
}

func TestDuplicateURLsHeaders(t *testing.T) {
	parse := func(a, b string) *Config {
		c, err := Parse([]byte(`{"api_url":"http://a","probes":[
{"name":"a","service_id":1,"url":"http://x","headers":`+a+`},
{"name":"b","service_id":1,"url":"http://x","headers":`+b+`}]}`), nil)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	if d := parse(`{"Host":"one"}`, `{"Host":"two"}`).DuplicateURLs(); len(d) != 0 {
		t.Fatalf("different headers reported: %v", d)
	}
	if d := parse(`{"X-A":"1","host":"h"}`, `{"Host":"h","x-a":"1"}`).DuplicateURLs(); len(d) != 1 {
		t.Fatalf("same headers not reported: %v", d)
	}
}

func TestMaxRedirectsForms(t *testing.T) {
	cases := []struct {
		name, field string
		want        int
	}{
		{"absent", ``, 5},
		{"zero", `,"max_redirects":0`, 0},
		{"three", `,"max_redirects":3`, 3},
		{"max", `,"max_redirects":20`, 20},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"`+tc.field+`}]}`), nil)
			if err != nil {
				t.Fatal(err)
			}
			if got := c.Probes[0].EffectiveMaxRedirects(); got != tc.want {
				t.Fatalf("got %d, want %d", got, tc.want)
			}
		})
	}
}

func TestMaxRedirectsErrorListedWithOthers(t *testing.T) {
	_, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":0,"url":"http://x","max_redirects":-1}]}`), nil)
	if err == nil || !strings.Contains(err.Error(), "service_id must be > 0") || !strings.Contains(err.Error(), "max_redirects must be 0-20") {
		t.Fatalf("%v", err)
	}
}

func TestPerProbeRetries(t *testing.T) {
	cfg := func(v string) string {
		return `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"` + v + `}]}`
	}
	for name, tc := range map[string]struct {
		in   string
		want *int
	}{"absent": {"", nil}, "zero": {`,"retries":0`, new(int)}, "three": {`,"retries":3`, ptr(3)}, "max": {`,"retries":10`, ptr(10)}} {
		c, err := Parse([]byte(cfg(tc.in)), nil)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		got := c.Probes[0].Retries
		if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
			t.Errorf("%s: got %v want %v", name, got, tc.want)
		}
	}
	for name, tc := range map[string]struct{ in, want string }{
		"negative": {`,"retries":-1`, "retries must be 0-10, got -1"},
		"too big":  {`,"retries":11`, "retries must be 0-10, got 11"},
		"string":   {`,"retries":"2"`, "cannot unmarshal"},
		"float":    {`,"retries":1.5`, "cannot unmarshal"},
	} {
		_, err := Parse([]byte(cfg(tc.in)), nil)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err %v, want %q", name, err, tc.want)
		}
	}
}

func ptr(n int) *int { return &n }

func TestEffectiveRetries(t *testing.T) {
	if got := (Probe{}).EffectiveRetries(2); got != 2 {
		t.Errorf("unset: %d", got)
	}
	if got := (Probe{Retries: ptr(0)}).EffectiveRetries(2); got != 0 {
		t.Errorf("zero: %d", got)
	}
	if got := (Probe{Retries: ptr(5)}).EffectiveRetries(2); got != 5 {
		t.Errorf("five: %d", got)
	}
}

func TestMaxLatencyMS(t *testing.T) {
	cfg := func(v string) string {
		return `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"` + v + `}]}`
	}
	for name, tc := range map[string]struct {
		in   string
		want *int
	}{"absent": {"", nil}, "one": {`,"max_latency_ms":1`, ptr(1)}, "default timeout max": {`,"max_latency_ms":5000`, ptr(5000)}, "custom timeout max": {`,"timeout_seconds":2,"max_latency_ms":2000`, ptr(2000)}} {
		c, err := Parse([]byte(cfg(tc.in)), nil)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		got := c.Probes[0].MaxLatencyMS
		if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
			t.Errorf("%s: got %v want %v", name, got, tc.want)
		}
	}
	for name, tc := range map[string]struct{ in, want string }{
		"zero":                {`,"max_latency_ms":0`, "max_latency_ms must be 1-5000, got 0"},
		"negative":            {`,"max_latency_ms":-1`, "max_latency_ms must be 1-5000, got -1"},
		"too big":             {`,"max_latency_ms":5001`, "max_latency_ms must be 1-5000, got 5001"},
		"over custom timeout": {`,"timeout_seconds":2,"max_latency_ms":2001`, "(a): max_latency_ms must be 1-2000, got 2001"},
		"string":              {`,"max_latency_ms":"9"`, "cannot unmarshal"},
	} {
		_, err := Parse([]byte(cfg(tc.in)), nil)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err %v, want %q", name, err, tc.want)
		}
	}
}

func TestMinCertDays(t *testing.T) {
	cfg := func(url, v string) string {
		return `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"` + url + `"` + v + `}]}`
	}
	for name, tc := range map[string]struct {
		url, in string
		want    *int
	}{"absent": {"https://x", "", nil}, "one": {"https://x", `,"min_cert_days":1`, ptr(1)}, "max": {"https://x", `,"min_cert_days":365`, ptr(365)}, "upper scheme": {"HTTPS://x", `,"min_cert_days":7`, ptr(7)}} {
		c, err := Parse([]byte(cfg(tc.url, tc.in)), nil)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		got := c.Probes[0].MinCertDays
		if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
			t.Errorf("%s: got %v want %v", name, got, tc.want)
		}
	}
	for name, tc := range map[string]struct{ url, in, want string }{
		"zero":     {"https://x", `,"min_cert_days":0`, "min_cert_days must be 1-365, got 0"},
		"negative": {"https://x", `,"min_cert_days":-1`, "min_cert_days must be 1-365, got -1"},
		"too big":  {"https://x", `,"min_cert_days":366`, "min_cert_days must be 1-365, got 366"},
		"http":     {"http://x", `,"min_cert_days":30`, "min_cert_days requires an https url"},
		"string":   {"https://x", `,"min_cert_days":"3"`, "cannot unmarshal"},
	} {
		_, err := Parse([]byte(cfg(tc.url, tc.in)), nil)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err %v, want %q", name, err, tc.want)
		}
	}
}

func TestTrailingData(t *testing.T) {
	if _, err := Parse([]byte(good+"\n  \t\n"), nil); err != nil {
		t.Fatalf("trailing whitespace should be valid: %v", err)
	}
	for _, tail := range []string{good, " x", "}", "{", "null"} {
		_, err := Parse([]byte(good+tail), nil)
		if err == nil || !strings.Contains(err.Error(), "unexpected data after the config object") {
			t.Errorf("tail %q: err = %v", tail, err)
		}
	}
	if _, err := Parse([]byte(good+" SECRET"), nil); err == nil || strings.Contains(err.Error(), "SECRET") {
		t.Errorf("error must not echo trailing bytes: %v", err)
	}
	_, _, err := Resolve("", false, env(map[string]string{"PROBE_CONFIG_JSON": good + good}))
	if err == nil || !strings.Contains(err.Error(), "PROBE_CONFIG_JSON") || !strings.Contains(err.Error(), "unexpected data") {
		t.Errorf("resolve err = %v", err)
	}
	p := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(p, []byte(good+"\nstray"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(p, nil); err == nil || !strings.Contains(err.Error(), "unexpected data") {
		t.Errorf("load err = %v", err)
	}
}

func TestStatusSetMarshalJSON(t *testing.T) {
	cases := []struct {
		name string
		set  StatusSet
		want string
	}{
		{"nil", nil, `0`},
		{"list", Codes(200, 204), `[200,204]`},
		{"single", Codes(204), `[204]`},
		{"empty", StatusSet{}, `[]`},
		{"ranges", StatusSet{{Lo: 404, Hi: 404}, {Lo: 200, Hi: 299}, {Lo: 300, Hi: 302}}, `[404,"2xx","300-302"]`},
		{"bad", StatusSet{{Bad: `"299-200"`}, {Bad: `""`}}, `["299-200",""]`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b, err := json.Marshal(tc.set)
			if err != nil || string(b) != tc.want {
				t.Fatalf("marshal: %s, %v; want %s", b, err, tc.want)
			}
			var back StatusSet
			if err := json.Unmarshal(b, &back); err != nil {
				t.Fatalf("unmarshal %s: %v", b, err)
			}
			if (back == nil) != (tc.set == nil) || !slices.Equal(back, tc.set) {
				t.Fatalf("round trip: %#v, want %#v", back, tc.set)
			}
		})
	}
	// Through Parse: nil and a list load back the same; [] is still rejected.
	for _, es := range []StatusSet{nil, Codes(200, 204), {{Lo: 200, Hi: 299}, {Lo: 404, Hi: 404}, {Lo: 500, Hi: 503}}} {
		b, _ := json.Marshal(es)
		c, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","expected_status":`+string(b)+`}]}`), nil)
		if err != nil {
			t.Fatalf("parse %s: %v", b, err)
		}
		if got := c.Probes[0].ExpectedStatus; (got == nil) != (es == nil) || !slices.Equal(got, es) {
			t.Fatalf("parse %s: %#v, want %#v", b, got, es)
		}
	}
	b, _ := json.Marshal(StatusSet{})
	if _, err := Parse([]byte(`{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x","expected_status":`+string(b)+`}]}`), nil); err == nil || !strings.Contains(err.Error(), "must not be an empty list") {
		t.Fatalf("[] should stay invalid, got %v", err)
	}
}

func TestRedacted(t *testing.T) {
	c := &Config{
		APIURL:          "https://api:apisecret@api.example",
		IntervalSeconds: 30,
		TimeoutSeconds:  5,
		BatchSize:       100,
		Probes: []Probe{
			{Name: "a", ServiceID: 1, URL: "https://u:probesecret@x.example/h", TimeoutSeconds: 5, Headers: map[string]string{"Authorization": "Bearer tok", "X-Key": "k"}},
			{Name: "b", ServiceID: 2, URL: "http://y.example/a%20b?q=1", TimeoutSeconds: 5},
		},
	}
	r := c.Redacted()
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"apisecret", "probesecret", "Bearer tok", `"k"`} {
		if strings.Contains(string(b), s) {
			t.Fatalf("%q leaked: %s", s, b)
		}
	}
	if r.APIURL != "https://api:xxxxx@api.example" || r.Probes[0].URL != "https://u:xxxxx@x.example/h" {
		t.Fatalf("urls not masked: %q %q", r.APIURL, r.Probes[0].URL)
	}
	if r.Probes[1].URL != "http://y.example/a%20b?q=1" {
		t.Fatalf("url without userinfo changed: %q", r.Probes[1].URL)
	}
	if want := map[string]string{"Authorization": "***", "X-Key": "***"}; !maps.Equal(r.Probes[0].Headers, want) {
		t.Fatalf("headers: %v, want %v", r.Probes[0].Headers, want)
	}
	if r.Probes[1].Headers != nil {
		t.Fatalf("nil headers should stay nil: %v", r.Probes[1].Headers)
	}
	// The receiver is untouched.
	if c.APIURL != "https://api:apisecret@api.example" || c.Probes[0].URL != "https://u:probesecret@x.example/h" || c.Probes[0].Headers["Authorization"] != "Bearer tok" || c.Probes[0].Headers["X-Key"] != "k" {
		t.Fatalf("receiver mutated: %+v", c)
	}
}

func TestEnabled(t *testing.T) {
	cfg := func(v string) string {
		return `{"api_url":"http://a","probes":[{"name":"a","service_id":1,"url":"http://x"` + v + `},{"name":"b","service_id":1,"url":"http://y"}]}`
	}
	for name, tc := range map[string]struct {
		in       string
		enabled  bool
		disabled int
	}{"absent": {"", true, 0}, "true": {`,"enabled":true`, true, 0}, "false": {`,"enabled":false`, false, 1}} {
		c, err := Parse([]byte(cfg(tc.in)), nil)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := c.Probes[0].IsEnabled(); got != tc.enabled {
			t.Errorf("%s: IsEnabled %v want %v", name, got, tc.enabled)
		}
		if got := c.DisabledCount(); got != tc.disabled {
			t.Errorf("%s: DisabledCount %d want %d", name, got, tc.disabled)
		}
	}
	// A disabled probe is still validated.
	if _, err := Parse([]byte(cfg(`,"enabled":false,"timeout_seconds":-1`)), nil); err == nil {
		t.Error("disabled probe with invalid timeout accepted")
	}
	if _, err := Parse([]byte(cfg(`,"enabled":"no"`)), nil); err == nil || !strings.Contains(err.Error(), "cannot unmarshal") {
		t.Errorf("string enabled: err %v", err)
	}
}
