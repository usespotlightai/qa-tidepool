// Command probe polls HTTP endpoints and reports up/down results to the
// Tidepool API.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/usespotlightai/qa-tidepool/probe/internal/check"
	"github.com/usespotlightai/qa-tidepool/probe/internal/config"
	"github.com/usespotlightai/qa-tidepool/probe/internal/report"
	"github.com/usespotlightai/qa-tidepool/probe/internal/runner"
	"github.com/usespotlightai/qa-tidepool/probe/internal/version"
)

// stdin is where -config - reads the config; tests replace it.
var stdin io.Reader = os.Stdin

func main() {
	os.Exit(run(os.Args[1:], os.Getenv, os.Stdout))
}

func run(args []string, getenv func(string) string, stdout io.Writer) int {
	fs := flag.NewFlagSet("probe", flag.ContinueOnError)
	cfgPath := fs.String("config", "", "path to JSON config, or - to read it from stdin; beats $PROBE_CONFIG_JSON and $PROBE_CONFIG (default $PROBE_CONFIG_JSON, then $PROBE_CONFIG)")
	once := fs.Bool("once", false, "run a single cycle and exit non-zero if reporting failed")
	failOnDown := fs.Bool("fail-on-down", false, "with -once, exit 1 if any check is still failing after its retries")
	jsonOut := fs.Bool("json", false, "print each probe result as one JSON object per line on stdout")
	retries := fs.Int("retries", 2, "retries after a failed check before reporting it down (0 disables)")
	retryBase := fs.Duration("retry-base", 200*time.Millisecond, "base delay of the exponential backoff between retries (full jitter, capped at 10s)")
	concurrency := fs.Int("concurrency", 10, "max checks running in parallel per cycle")
	maxBuffer := fs.Int("max-buffer", report.DefaultMaxBuffer, "max results buffered while the API is unreachable; oldest dropped beyond it")
	interval := fs.Int("interval", 0, "override the config-level interval_seconds (>= 1); per-probe interval_seconds are unchanged")
	list := fs.Bool("list", false, "print one line per probe (name, service_id, method, url, interval, timeout, expected status) and exit 0; does not probe or report")
	printCfg := fs.Bool("print-config", false, "print the resolved config as JSON on stdout (header values shown as ***) and exit 0; does not probe or report")
	validate := fs.Bool("validate", false, "load and check the config, print any problems and exit (0 valid, 2 invalid); does not probe or report")
	dryRun := fs.Bool("dry-run", false, "run checks and log results, but never report them to the API (default $PROBE_DRY_RUN: true or false)")
	showVersion := fs.Bool("version", false, "print the probe version and exit")
	reportTimeout := fs.Duration("report-timeout", report.DefaultFlushTimeout, "time limit for reporting a batch to the API")
	logLevel := fs.String("log-level", "info", "log level: debug, info, warn or error (default $PROBE_LOG_LEVEL: debug, info, warn or error)")
	logFormat := fs.String("log-format", "text", "log format: text or json")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *showVersion {
		fmt.Fprintf(stdout, "tidepool-probe %s\n", version.Version)
		return 0
	}
	explicit := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { explicit[f.Name] = true })
	var err error
	if *retries, *retryBase, *reportTimeout, *concurrency, *maxBuffer, err = envOverride(explicit, *retries, *retryBase, *reportTimeout, *concurrency, *maxBuffer, getenv); err != nil {
		fmt.Fprintf(os.Stderr, "probe: %v\n", err)
		return 2
	}
	if *dryRun, err = envDryRun(explicit, *dryRun, getenv); err != nil {
		fmt.Fprintf(os.Stderr, "probe: %v\n", err)
		return 2
	}
	if *retries < 0 || *retryBase <= 0 || *reportTimeout <= 0 || *concurrency < 1 || *maxBuffer < 1 {
		fmt.Fprintln(os.Stderr, "probe: -retries/PROBE_RETRIES must be >= 0, -retry-base/PROBE_RETRY_BASE must be > 0, -report-timeout/PROBE_REPORT_TIMEOUT must be > 0, -concurrency/PROBE_CONCURRENCY must be >= 1, and -max-buffer/PROBE_MAX_BUFFER must be >= 1")
		return 2
	}
	var cfgOpts []config.Option
	if explicit["interval"] {
		if *interval < 1 {
			fmt.Fprintln(os.Stderr, "probe: -interval must be >= 1")
			return 2
		}
		cfgOpts = append(cfgOpts, config.WithInterval(*interval))
	}
	var lvl slog.Level
	if v := strings.TrimSpace(getenv("PROBE_LOG_LEVEL")); !explicit["log-level"] && v != "" {
		var err error
		lvl, err = parseLogLevel(v)
		if err != nil {
			fmt.Fprintf(os.Stderr, "probe: PROBE_LOG_LEVEL: %v\n", err)
			return 2
		}
	} else {
		var err error
		lvl, err = parseLogLevel(*logLevel)
		if err != nil {
			fmt.Fprintf(os.Stderr, "probe: -log-level: %v\n", err)
			return 2
		}
	}
	var format string
	if v := strings.TrimSpace(getenv("PROBE_LOG_FORMAT")); !explicit["log-format"] && v != "" {
		if format, err = parseLogFormat(v); err != nil {
			fmt.Fprintf(os.Stderr, "probe: PROBE_LOG_FORMAT: %v\n", err)
			return 2
		}
	} else if format, err = parseLogFormat(*logFormat); err != nil {
		fmt.Fprintf(os.Stderr, "probe: -log-format: %v\n", err)
		return 2
	}
	opts := &slog.HandlerOptions{Level: lvl}
	var h slog.Handler = slog.NewTextHandler(os.Stderr, opts)
	if format == "json" {
		h = slog.NewJSONHandler(os.Stderr, opts)
	}
	log := slog.New(h)

	cfg, source, err := config.ResolveReader(*cfgPath, explicit["config"], getenv, stdin, cfgOpts...)
	if err != nil {
		fmt.Fprintf(os.Stderr, "probe: %v\n", err)
		return 2
	}

	if *list {
		listProbes(stdout, cfg)
		return 0
	}

	if *printCfg {
		return printConfig(stdout, cfg)
	}

	if *validate {
		config.LogDuplicates(cfg, log)
		warnRetryOverrun(cfg, *retries, log)
		runner.WarnStaleIntervals(cfg, log)
		fmt.Fprintf(stdout, "config ok: source=%s probes=%d\n", source, len(cfg.Probes))
		return 0
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	r := &runner.Runner{
		Cfg:         cfg,
		Checker:     &check.Checker{Client: check.NewClient(), Now: time.Now, Retries: *retries, RetryBase: *retryBase, Log: log},
		Reporter:    &report.Reporter{Client: &http.Client{Timeout: *reportTimeout}, APIURL: cfg.APIURL, BatchSize: cfg.BatchSize, MaxBuffer: *maxBuffer, FlushTimeout: *reportTimeout, Log: log},
		NewTicker:   runner.RealTicker,
		Concurrency: *concurrency,
		Log:         log,
		DryRun:      *dryRun,
	}
	if *jsonOut {
		r.Out = stdout
	}
	config.LogDuplicates(cfg, log)
	if *once {
		if *dryRun {
			log.Info("dry run: results are not reported")
		}
		if err := r.Cycle(ctx); err != nil {
			log.Error("cycle failed", "err", err)
			return 1
		}
		if *failOnDown && r.LastDown > 0 {
			log.Error("probes down", "down", r.LastDown, "probes", len(cfg.Probes))
			return 1
		}
		return 0
	}
	warnRetryOverrun(cfg, *retries, log)
	reload := make(chan struct{}, 1)
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)
	if path, ok := strings.CutPrefix(source, "file:"); ok {
		r.Load = func() (*config.Config, error) { return config.Load(path, getenv, cfgOpts...) }
	}
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-hup:
				if r.Load == nil {
					if source == "stdin" {
						log.Info("SIGHUP ignored: config comes from stdin")
					} else {
						log.Info("SIGHUP ignored: config comes from PROBE_CONFIG_JSON")
					}
					continue
				}
				select {
				case reload <- struct{}{}:
				default: // a reload is already pending
				}
			}
		}
	}()
	log.Info("probe started", "config_source", source, "probes", len(cfg.Probes), "interval_seconds", cfg.IntervalSeconds, "interval_override", explicit["interval"], "tick_seconds", cfg.TickSeconds(), "retries", *retries, "retry_base", *retryBase, "report_timeout", *reportTimeout, "concurrency", *concurrency, "max_buffer", *maxBuffer, "log_level", lvl, "log_format", format, "dry_run", *dryRun, "version", version.Version, "go_version", runtime.Version())
	for _, p := range cfg.Probes {
		log.Info("probe", "probe", p.Name, "url", p.URL, "method", p.EffectiveMethod(), "max_redirects", p.EffectiveMaxRedirects(), "retries", p.EffectiveRetries(*retries), "max_latency_ms", p.MaxLatencyMSOrZero(), "headers", p.HeaderNames())
	}
	r.Run(ctx, reload)
	log.Info("probe stopped")
	return 0
}

// parseLogLevel maps debug, info, warn or error (any case, surrounding space
// ignored) to a slog level. It is stricter than slog.Level.UnmarshalText, which
// also takes offsets such as INFO+2.
func parseLogLevel(s string) (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	}
	return 0, fmt.Errorf("invalid value %q (want debug, info, warn or error)", s)
}

// warnRetryOverrun logs one warning per probe whose effective retries could outlast its interval.
func warnRetryOverrun(cfg *config.Config, retries int, log *slog.Logger) {
	for _, p := range cfg.Probes {
		pr := p.EffectiveRetries(retries)
		if eff := cfg.EffectiveInterval(p); (pr+1)*p.TimeoutSeconds > eff {
			log.Warn("retries may overrun the interval", "probe", p.Name, "retries", pr, "timeout_seconds", p.TimeoutSeconds, "interval_seconds", eff)
		}
	}
}

// parseLogFormat maps text or json (any case, surrounding space ignored) to the
// canonical format name.
func parseLogFormat(s string) (string, error) {
	switch f := strings.ToLower(strings.TrimSpace(s)); f {
	case "text", "json":
		return f, nil
	}
	return "", fmt.Errorf("invalid value %q (want text or json)", s)
}

// envOverride applies PROBE_RETRIES, PROBE_RETRY_BASE, PROBE_REPORT_TIMEOUT, PROBE_CONCURRENCY and PROBE_MAX_BUFFER
// to their respective settings whose flag was not given (explicit, by flag name).
// A blank value counts as unset. Range checks are left to the caller, so flag and env share them.
func envOverride(explicit map[string]bool, retries int, retryBase, reportTimeout time.Duration, concurrency, maxBuffer int, getenv func(string) string) (int, time.Duration, time.Duration, int, int, error) {
	if v := strings.TrimSpace(getenv("PROBE_RETRIES")); v != "" && !explicit["retries"] {
		n, err := strconv.Atoi(v)
		if err != nil {
			return 0, 0, 0, 0, 0, fmt.Errorf("PROBE_RETRIES: invalid value %q", v)
		}
		retries = n
	}
	if v := strings.TrimSpace(getenv("PROBE_RETRY_BASE")); v != "" && !explicit["retry-base"] {
		d, err := time.ParseDuration(v)
		if err != nil {
			return 0, 0, 0, 0, 0, fmt.Errorf("PROBE_RETRY_BASE: invalid value %q", v)
		}
		retryBase = d
	}
	if v := strings.TrimSpace(getenv("PROBE_REPORT_TIMEOUT")); v != "" && !explicit["report-timeout"] {
		d, err := time.ParseDuration(v)
		if err != nil {
			return 0, 0, 0, 0, 0, fmt.Errorf("PROBE_REPORT_TIMEOUT: invalid value %q", v)
		}
		reportTimeout = d
	}
	if v := strings.TrimSpace(getenv("PROBE_CONCURRENCY")); v != "" && !explicit["concurrency"] {
		n, err := strconv.Atoi(v)
		if err != nil {
			return 0, 0, 0, 0, 0, fmt.Errorf("PROBE_CONCURRENCY: invalid value %q", v)
		}
		concurrency = n
	}
	if v := strings.TrimSpace(getenv("PROBE_MAX_BUFFER")); v != "" && !explicit["max-buffer"] {
		n, err := strconv.Atoi(v)
		if err != nil {
			return 0, 0, 0, 0, 0, fmt.Errorf("PROBE_MAX_BUFFER: invalid value %q", v)
		}
		maxBuffer = n
	}
	return retries, retryBase, reportTimeout, concurrency, maxBuffer, nil
}

// listProbes prints one tab-separated line per probe: name, service_id,
// method, url, interval, timeout, expected status ("2xx" when unset, else the
// codes and ranges comma-separated). Headers are never printed.
func listProbes(w io.Writer, cfg *config.Config) {
	for _, p := range cfg.Probes {
		fmt.Fprintf(w, "%s\t%d\t%s\t%s\t%ds\t%ds\t%s\n", p.Name, p.ServiceID, p.EffectiveMethod(), p.URL, cfg.EffectiveInterval(p), p.TimeoutSeconds, p.ExpectedStatus)
	}
}

// printConfig writes the resolved config as indented JSON, with header values
// as "***" (see config.Redacted). It returns the exit code: 0, or 1 if the
// write fails.
func printConfig(w io.Writer, cfg *config.Config) int {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	if err := enc.Encode(cfg.Redacted()); err != nil {
		fmt.Fprintf(os.Stderr, "probe: -print-config: %v\n", err)
		return 1
	}
	return 0
}

// envDryRun applies PROBE_DRY_RUN ("true" or "false", case-sensitive) when -dry-run was not given
// (explicit, by flag name). A blank value counts as unset; anything else is an error.
func envDryRun(explicit map[string]bool, dryRun bool, getenv func(string) string) (bool, error) {
	v := strings.TrimSpace(getenv("PROBE_DRY_RUN"))
	if v == "" || explicit["dry-run"] {
		return dryRun, nil
	}
	switch v {
	case "true":
		return true, nil
	case "false":
		return false, nil
	}
	return false, fmt.Errorf("PROBE_DRY_RUN: invalid value %q", v)
}
