// Package config loads and validates the probe configuration file.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"slices"
	"strings"
)

const (
	DefaultIntervalSeconds = 30
	DefaultTimeoutSeconds  = 5
	DefaultBatchSize       = 100
	// MaxBatchSize is the API's maximum number of results per batch.
	MaxBatchSize = 100
	// APIFreshnessSeconds is how old a probe result can be before the API
	// ignores it (inclusive). It mirrors PROBE_FRESH_MS in
	// api/src/domain/public-status.ts; keep the two in step.
	APIFreshnessSeconds = 180
	// DefaultMaxRedirects is the redirect limit of a probe without max_redirects;
	// MaxMaxRedirects is the highest max_redirects accepted.
	DefaultMaxRedirects = 5
	MaxMaxRedirects     = 20
	MethodGET           = "GET"
	MethodHEAD          = "HEAD"
	// MaxRetries is the largest per-probe retries value.
	MaxRetries = 10
	// MaxMinCertDays is the largest per-probe min_cert_days value.
	MaxMinCertDays = 365
)

// Probe is one HTTP endpoint to check.
type Probe struct {
	Name           string `json:"name"`
	ServiceID      int    `json:"service_id"`
	URL            string `json:"url"`
	TimeoutSeconds int    `json:"timeout_seconds"`
	// timeoutInherited is set by Load when TimeoutSeconds came from the
	// config-level timeout_seconds rather than the probe itself.
	timeoutInherited bool
	// IntervalSeconds 0 means use the config-level interval_seconds.
	IntervalSeconds int `json:"interval_seconds"`
	// ExpectedStatus nil (absent or 0) means any 2xx.
	ExpectedStatus StatusSet `json:"expected_status"`
	// BodyContains, when non-empty, must appear (case-sensitive) in the first
	// 1 MiB of the response body. Empty means no check.
	BodyContains string `json:"body_contains"`
	// BodyNotContains, when non-empty, must not appear (case-sensitive) in the first
	// 1 MiB of the response body. Empty means no check.
	BodyNotContains string `json:"body_not_contains"`
	// Method is GET (default) or HEAD; empty means GET.
	Method string `json:"method"`
	// Headers are extra request headers, by name. Values may be secrets: they
	// are never logged or put in errors. Host sets the request's virtual host.
	Headers map[string]string `json:"headers"`
	// MaxRedirects is how many redirects the probe follows; nil means
	// DefaultMaxRedirects, and 0 means any redirect is a failure.
	MaxRedirects *int `json:"max_redirects"`
	// Retries overrides the global -retries for this probe: 0-10, where 0
	// means no retries. nil (absent) uses the global value.
	Retries *int `json:"retries"`
	// MaxLatencyMS fails an otherwise-up check that took longer than this many
	// milliseconds: 1 up to timeout_seconds*1000. nil means no limit.
	MaxLatencyMS *int `json:"max_latency_ms"`
	// MinCertDays fails the check when the leaf TLS certificate expires in
	// fewer days: 1-365, https URLs only. nil (absent) means no check.
	MinCertDays *int `json:"min_cert_days"`
}

// StatusSet is the accepted HTTP status codes. In JSON it is one code or a
// list of codes; 0 decodes to nil (any 2xx). An explicit [] stays non-nil so
// validation can reject it.
type StatusSet []int

// UnmarshalJSON accepts an integer or an array of integers.
func (s *StatusSet) UnmarshalJSON(data []byte) error {
	data = bytes.TrimSpace(data)
	if len(data) > 0 && data[0] == '[' {
		var codes []int
		if err := json.Unmarshal(data, &codes); err != nil {
			return fmt.Errorf("expected_status must be an integer or a list of integers: %w", err)
		}
		if codes == nil {
			codes = []int{}
		}
		*s = codes
		return nil
	}
	var code int
	if bytes.Equal(data, []byte("null")) || json.Unmarshal(data, &code) != nil {
		return fmt.Errorf("expected_status must be an integer or a list of integers, got %s", data)
	}
	if code == 0 {
		*s = nil
	} else {
		*s = StatusSet{code}
	}
	return nil
}

// MarshalJSON writes nil as 0, which UnmarshalJSON reads back as nil (any
// 2xx), and anything else as a list, so the output always parses again.
func (s StatusSet) MarshalJSON() ([]byte, error) {
	if s == nil {
		return []byte("0"), nil
	}
	return json.Marshal([]int(s))
}

// key returns a comparable form of s: the sorted codes without duplicates, so
// [204, 200] and [200, 204, 200] are the same set.
func (s StatusSet) key() string {
	codes := slices.Clone(s)
	slices.Sort(codes)
	codes = slices.Compact(codes)
	return fmt.Sprint(codes)
}

// rejectedHeaders are names the probe sets itself or that would break the
// request framing; lowercase.
var rejectedHeaders = []string{"user-agent", "content-length", "transfer-encoding", "connection"}

// validHeaderName reports whether s is an RFC 7230 token.
func validHeaderName(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("!#$%&'*+-.^_`|~", r)) {
			return false
		}
	}
	return true
}

// HeaderNames returns the probe's header names, lowercased and sorted.
func (p Probe) HeaderNames() []string {
	names := make([]string, 0, len(p.Headers))
	for n := range p.Headers {
		names = append(names, strings.ToLower(n))
	}
	slices.Sort(names)
	return names
}

// headersKey is a comparable form of the headers: names lowercased, sorted.
func (p Probe) headersKey() string {
	var b strings.Builder
	for _, n := range p.HeaderNames() {
		for k, v := range p.Headers {
			if strings.ToLower(k) == n {
				fmt.Fprintf(&b, "%q=%q;", n, v)
			}
		}
	}
	return b.String()
}

// Config is the probe configuration.
type Config struct {
	APIURL          string `json:"api_url"`
	IntervalSeconds int    `json:"interval_seconds"`
	// TimeoutSeconds is the default timeout of probes without their own; 0 means 5.
	TimeoutSeconds int     `json:"timeout_seconds"`
	BatchSize      int     `json:"batch_size"`
	Probes         []Probe `json:"probes"`
}

// EffectiveInterval returns the probe's own interval, or the global one when unset.
func (c *Config) EffectiveInterval(p Probe) int {
	if p.IntervalSeconds > 0 {
		return p.IntervalSeconds
	}
	return c.IntervalSeconds
}

// EffectiveMethod returns the probe's HTTP method, GET when unset.
func (p Probe) EffectiveMethod() string {
	if p.Method != "" {
		return p.Method
	}
	return MethodGET
}

// EffectiveMaxRedirects returns the probe's redirect limit, DefaultMaxRedirects when unset.
func (p Probe) EffectiveMaxRedirects() int {
	if p.MaxRedirects != nil {
		return *p.MaxRedirects
	}
	return DefaultMaxRedirects
}

// MaxLatencyMSOrZero returns max_latency_ms, or 0 when unset (no limit).
func (p Probe) MaxLatencyMSOrZero() int {
	if p.MaxLatencyMS != nil {
		return *p.MaxLatencyMS
	}
	return 0
}

// EffectiveRetries returns the probe's own retries, or global when unset.
func (p Probe) EffectiveRetries(global int) int {
	if p.Retries != nil {
		return *p.Retries
	}
	return global
}

// TickSeconds is the gcd of all effective intervals: the finest tick that
// lets every probe run on its own interval.
func (c *Config) TickSeconds() int {
	g := c.IntervalSeconds
	for _, p := range c.Probes {
		a, b := g, c.EffectiveInterval(p)
		for b != 0 {
			a, b = b, a%b
		}
		g = a
	}
	return g
}

// Load reads the JSON file at path, applies the TIDEPOOL_API_URL override and
// defaults, and validates. All problems are reported in one error.
func Load(path string, getenv func(string) string) (*Config, error) {
	if path == "" {
		return nil, errors.New("no config file: set PROBE_CONFIG_JSON, set PROBE_CONFIG or pass -config")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read config: %w", err)
	}
	return Parse(data, getenv)
}

// Resolve picks the config source and loads it. Precedence: an explicit
// -config flag (flagSet) wins; otherwise PROBE_CONFIG_JSON when non-blank;
// otherwise the file named by PROBE_CONFIG. Invalid JSON is reported, never
// replaced by a fallback to the file. source describes what was used, for
// logging; it never contains the JSON body.
func Resolve(flagPath string, flagSet bool, getenv func(string) string) (cfg *Config, source string, err error) {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	if flagSet {
		cfg, err = Load(flagPath, getenv)
		return cfg, "file:" + flagPath, err
	}
	if js := strings.TrimSpace(getenv("PROBE_CONFIG_JSON")); js != "" {
		cfg, err = Parse([]byte(js), getenv)
		if err != nil {
			return nil, "env:PROBE_CONFIG_JSON", fmt.Errorf("PROBE_CONFIG_JSON: %w", err)
		}
		return cfg, "env:PROBE_CONFIG_JSON", nil
	}
	path := getenv("PROBE_CONFIG")
	cfg, err = Load(path, getenv)
	return cfg, "file:" + path, err
}

// Parse is Load without the file read.
func Parse(data []byte, getenv func(string) string) (*Config, error) {
	var c Config
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	end := dec.InputOffset()
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		// Report the offset only: the body can hold header secrets and is never logged.
		return nil, fmt.Errorf("parse config: unexpected data after the config object at byte offset %d", end)
	}
	if getenv != nil {
		if v := strings.TrimSpace(getenv("TIDEPOOL_API_URL")); v != "" {
			c.APIURL = v
		}
	}
	c.APIURL = strings.TrimRight(strings.TrimSpace(c.APIURL), "/")
	if c.IntervalSeconds == 0 {
		c.IntervalSeconds = DefaultIntervalSeconds
	}
	// A negative top-level value is left for validate to report once.
	if c.TimeoutSeconds == 0 {
		c.TimeoutSeconds = DefaultTimeoutSeconds
	}
	if c.BatchSize == 0 {
		c.BatchSize = DefaultBatchSize
	}
	for i := range c.Probes {
		p := &c.Probes[i]
		p.Name = strings.TrimSpace(p.Name)
		if p.TimeoutSeconds == 0 {
			p.TimeoutSeconds = DefaultTimeoutSeconds
			if c.TimeoutSeconds > 0 {
				p.TimeoutSeconds = c.TimeoutSeconds
			}
			p.timeoutInherited = true
		}
	}
	if err := c.validate(); err != nil {
		return nil, err
	}
	return &c, nil
}

// DuplicateProbes is a pair of probes that check the same URL for the same
// service. First is the earliest such probe in the config.
type DuplicateProbes struct{ First, Second Probe }

// DuplicateURLs returns, in config order, every probe that checks the same
// service, normalized URL, expected_status, method and headers as an earlier probe, paired with
// that earlier probe. Probes that differ only in expected_status, method or headers are distinct
// checks and are not reported.
func (c *Config) DuplicateURLs() []DuplicateProbes {
	type key struct {
		serviceID int
		url       string
		status    string
		method    string
		headers   string
	}
	first := map[key]Probe{}
	var out []DuplicateProbes
	for _, p := range c.Probes {
		k := key{p.ServiceID, normalizeURL(p.URL), p.ExpectedStatus.key(), p.EffectiveMethod(), p.headersKey()}
		if f, ok := first[k]; ok {
			out = append(out, DuplicateProbes{First: f, Second: p})
			continue
		}
		first[k] = p
	}
	return out
}

// LogDuplicates logs one "duplicate probe url" warning per pair from
// DuplicateURLs. It only warns; the config stays valid.
func LogDuplicates(c *Config, log *slog.Logger) {
	for _, d := range c.DuplicateURLs() {
		log.Warn("duplicate probe url", "probe", d.First.Name, "duplicate", d.Second.Name, "service_id", d.First.ServiceID, "url", d.Second.URL)
	}
}

// normalizeURL makes trivially different forms of a URL compare equal: scheme
// and host are lowercased, the default port is dropped, trailing slashes are
// stripped from the path and the fragment is dropped. The query is kept as is.
// An unparsable URL is returned unchanged.
func normalizeURL(s string) string {
	u, err := url.Parse(s)
	if err != nil {
		return s
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	if (u.Scheme == "http" && u.Port() == "80") || (u.Scheme == "https" && u.Port() == "443") {
		u.Host = strings.TrimSuffix(u.Host, ":"+u.Port())
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = strings.TrimRight(u.RawPath, "/")
	u.Fragment, u.RawFragment = "", ""
	return u.String()
}

func validHTTPURL(s string) bool {
	u, err := url.Parse(s)
	if err != nil {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func hasUserinfo(s string) bool {
	u, err := url.Parse(s)
	if err != nil {
		return false
	}
	return u.User != nil
}

func redactURL(s string) string {
	u, err := url.Parse(s)
	if err != nil {
		if idx := strings.LastIndex(s, "@"); idx > -1 {
			if schemeIdx := strings.Index(s, "://"); schemeIdx > -1 {
				return s[:schemeIdx+3] + "***" + s[idx:]
			}
		}
		return s
	}
	return u.Redacted()
}

// Redacted returns a copy of c that is safe to print: every header value is
// "***" and URL passwords are masked. c is not modified. validate already
// rejects userinfo, so the URL masking is only a safety net.
func (c *Config) Redacted() *Config {
	r := *c
	r.APIURL = redactUserinfo(c.APIURL)
	if c.Probes != nil {
		r.Probes = make([]Probe, len(c.Probes))
	}
	for i, p := range c.Probes {
		p.URL = redactUserinfo(p.URL)
		if p.Headers != nil {
			h := make(map[string]string, len(p.Headers))
			for n := range p.Headers {
				h[n] = "***"
			}
			p.Headers = h
		}
		r.Probes[i] = p
	}
	return &r
}

// redactUserinfo is redactURL for URLs that may carry credentials; any other
// URL is returned exactly as given, not re-encoded.
func redactUserinfo(s string) string {
	if u, err := url.Parse(s); err == nil && u.User == nil {
		return s
	}
	return redactURL(s)
}

func (c *Config) validate() error {
	var errs []string
	add := func(format string, a ...any) { errs = append(errs, fmt.Sprintf(format, a...)) }

	if c.APIURL == "" {
		add("api_url is required (or set TIDEPOOL_API_URL)")
	} else if hasUserinfo(c.APIURL) {
		add("api_url must not contain credentials (userinfo); remove user:pass@ from the url")
	} else if !validHTTPURL(c.APIURL) {
		add("api_url %q must be an http or https URL", redactURL(c.APIURL))
	}
	if c.IntervalSeconds < 0 {
		add("interval_seconds must be > 0")
	}
	if c.TimeoutSeconds < 0 {
		add("timeout_seconds must be > 0")
	}
	if c.BatchSize < 0 {
		add("batch_size must be > 0")
	} else if c.BatchSize > MaxBatchSize {
		add("batch_size must be <= %d", MaxBatchSize)
	}
	if len(c.Probes) == 0 {
		add("probes must contain at least one probe")
	}
	seen := map[string]bool{}
	for i, p := range c.Probes {
		label := fmt.Sprintf("probes[%d]", i)
		if p.Name == "" {
			add("%s: name is required", label)
		} else {
			label = fmt.Sprintf("probes[%d] (%s)", i, p.Name)
			if len(p.Name) > 100 {
				add("%s: name must be at most 100 characters", label)
			}
			if seen[p.Name] {
				add("%s: duplicate name", label)
			}
			seen[p.Name] = true
		}
		if p.ServiceID <= 0 {
			add("%s: service_id must be > 0", label)
		}
		if hasUserinfo(p.URL) {
			add("%s: url must not contain credentials (userinfo); remove user:pass@ from the url", label)
		} else if !validHTTPURL(p.URL) {
			add("%s: url %q must be an http or https URL", label, redactURL(p.URL))
		}
		if p.TimeoutSeconds < 0 {
			add("%s: timeout_seconds must be > 0", label)
		}
		if p.IntervalSeconds < 0 {
			add("%s: interval_seconds must be > 0", label)
		}
		if eff := c.EffectiveInterval(p); p.TimeoutSeconds > eff && eff > 0 {
			src := ""
			if p.timeoutInherited {
				src = ", from config"
			}
			add("%s: timeout_seconds (%d%s) must be <= interval_seconds (%d)", label, p.TimeoutSeconds, src, eff)
		}
		if p.ExpectedStatus != nil && len(p.ExpectedStatus) == 0 {
			add("%s: expected_status must not be an empty list", label)
		}
		for _, code := range p.ExpectedStatus {
			if code < 100 || code > 599 {
				add("%s: expected_status must be 100-599, got %d", label, code)
			}
		}
		if p.Method != "" && p.Method != MethodGET && p.Method != MethodHEAD {
			add("%s: method must be GET or HEAD, got %q", label, p.Method)
		}
		if p.MaxRedirects != nil && (*p.MaxRedirects < 0 || *p.MaxRedirects > MaxMaxRedirects) {
			add("%s: max_redirects must be 0-%d, got %d", label, MaxMaxRedirects, *p.MaxRedirects)
		}
		if p.Retries != nil && (*p.Retries < 0 || *p.Retries > MaxRetries) {
			add("%s: retries must be 0-%d, got %d", label, MaxRetries, *p.Retries)
		}
		if p.MaxLatencyMS != nil && (*p.MaxLatencyMS < 1 || *p.MaxLatencyMS > p.TimeoutSeconds*1000) {
			add("%s: max_latency_ms must be 1-%d, got %d", label, p.TimeoutSeconds*1000, *p.MaxLatencyMS)
		}
		if p.MinCertDays != nil {
			if *p.MinCertDays < 1 || *p.MinCertDays > MaxMinCertDays {
				add("%s: min_cert_days must be 1-%d, got %d", label, MaxMinCertDays, *p.MinCertDays)
			}
			if u, err := url.Parse(p.URL); err == nil && !strings.EqualFold(u.Scheme, "https") && validHTTPURL(p.URL) {
				add("%s: min_cert_days requires an https url", label)
			}
		}
		if p.EffectiveMethod() == MethodHEAD && p.BodyContains != "" {
			add("%s: body_contains cannot be used with method HEAD (a HEAD response has no body)", label)
		}
		if p.EffectiveMethod() == MethodHEAD && p.BodyNotContains != "" {
			add("%s: body_not_contains cannot be used with method HEAD (a HEAD response has no body)", label)
		}
		lower := map[string]bool{}
		names := make([]string, 0, len(p.Headers))
		for n := range p.Headers {
			names = append(names, n)
		}
		slices.Sort(names)
		for _, n := range names {
			v := p.Headers[n]
			switch {
			case !validHeaderName(n):
				add("%s: headers: invalid name %q", label, n)
				continue
			case slices.Contains(rejectedHeaders, strings.ToLower(n)):
				add("%s: headers: %q cannot be set", label, n)
			case lower[strings.ToLower(n)]:
				add("%s: headers: duplicate name %q", label, n)
			}
			lower[strings.ToLower(n)] = true
			if v == "" {
				add("%s: headers: %q has an empty value", label, n)
			} else if strings.ContainsFunc(v, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
				add("%s: headers: %q value contains control characters", label, n)
			}
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("invalid config:\n  - %s", strings.Join(errs, "\n  - "))
	}
	return nil
}
