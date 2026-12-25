# probe

A Go binary that polls HTTP endpoints and reports up/down results to the
Tidepool API (`POST /probes/results`). Standard library only; Go 1.27.

## Build, test, vet

```
cd probe
go build -o probe .
go test ./...
go vet ./...
gofmt -l .        # must print nothing
```

## Run

```
PROBE_CONFIG=probe.json ./probe          # poll forever
./probe -config probe.json -once         # one cycle, then exit
gen-config | ./probe -config -           # read the config from stdin
```

Flags: `-config`, `-once`, `-fail-on-down`, `-json`, `-retries`, `-retry-base`, `-report-timeout`, `-concurrency`, `-max-buffer`, `-interval`, `-validate`, `-list`, `-print-config`, `-log-level`, `-log-format`, `-dry-run`, `-version`.

`-dry-run` runs the checks and logs each result as `probe.result ... reported=false`, but never
reports to the API (the results `POST /probes/results` is the probe's only API call), so a config can be
tried against production endpoints. It works with `-once` and the loop; `-json` still prints to stdout.
`probe started` shows `dry_run=true`. Nothing is flushed, so `-once -dry-run` exits 0 even if the API
is down. `TIDEPOOL_API_URL`/`api_url` is still required.

`PROBE_DRY_RUN` (`true` or `false`, case-sensitive, surrounding whitespace ignored) sets `-dry-run` when the
flag is not given; a given flag always wins, and a blank value counts as unset. Any other value prints
`probe: PROBE_DRY_RUN: invalid value "<v>"` and exits 2.

`-version` prints `tidepool-probe <version>` and exits 0.

`-interval N` replaces the config-level `interval_seconds` (whole seconds, >= 1), so a config can be tried at
another rate without editing it; probes with their own `interval_seconds` keep it. It is applied after defaults and
checked like a value from the file: a probe whose timeout (its own, the config's `timeout_seconds` or the default 5)
exceeds it fails validation and exits 2. It applies whatever the config source (file, `PROBE_CONFIG_JSON` or
`-config -`). `0`, a negative value or a non-integer (`1.5`, `abc`) exits 2. It applies
to `-list`, `-print-config` and `-validate`, and is kept across a SIGHUP reload. There is no env var for it. The
`probe started` line shows the effective `interval_seconds` and `interval_override` (`true` when the flag is given).

`-validate` loads the config exactly as a normal start does (config source, `TIDEPOOL_API_URL`, and the
`-retries`/`-retry-base`/`-report-timeout` flags and `PROBE_*` overrides with their range checks), then exits
without probing or reporting. Valid: prints `config ok: source=<config_source> probes=N` on stdout and exits 0.
Invalid: prints every problem on stderr as `probe: invalid config:` plus one `- ...` line each, and exits 2.
Warnings (duplicate probe URLs, interval above the API freshness window, retries that may overrun the interval)
go to stderr and do not change the exit code. It beats `-once` and `-json` (no result lines); `-version` beats it.

`-list` loads the config exactly as `-validate` does (same sources, defaults and checks; a bad config exits 2
with the same stderr message), prints one line per probe on stdout in config order and exits 0 without probing or
reporting. Fields are tab-separated, no header: `name`, `service_id`, `method`, `url`, `interval`, `timeout`, `expected status`, where
interval (the probe's own or the config default) and timeout are in seconds and expected status is `2xx` when unset, else
the codes and ranges in config order, comma-separated (a whole hundred as `Nxx`, another range as `lo-hi`), e.g. `api\t3\tGET\thttps://x/h\t30s\t5s\t2xx`.
Header names and values are never printed. With `-validate`, `-list` wins; warnings are not logged.

`-print-config` loads the config exactly as `-validate` does (same sources, `TIDEPOOL_API_URL` override, defaults
and checks; a bad config exits 2 with the same stderr message and nothing on stdout), prints the resolved config as
indented JSON on stdout and exits 0 without probing or reporting. The output is the config file format with defaults
filled in (`interval_seconds`, `timeout_seconds`, `batch_size` and each probe's `timeout_seconds`); per-probe fields
left unset stay unset (`interval_seconds: 0`, `method: ""`, `expected_status: 0` for any 2xx, `null` options); a set `expected_status` prints as a list of codes and range
strings, with a range written as `"Nxx"` for a whole hundred and `"lo-hi"` otherwise (`[200,"3xx","500-503"]`). Header
names are shown and every header value is `***`, so the output can be fed back to `-config` unchanged apart from
the header values. Runtime settings from flags and `PROBE_*` variables (`-retries`, `-dry-run` and so on) are not
part of it. It beats `-validate`, `-once` and `-json` (no warnings, no result lines); with `-list`, `-list` wins.

`-retries N` (default 2) retries a failed check N times after the first try, so up to N+1
attempts; `0` disables retrying. Before retry n the probe sleeps a random time in
`[0, min(10s, retry-base * 2^(n-1)))` (exponential backoff, full jitter). `-retry-base`
(default 200ms) must be > 0. A check that still fails reports `error` as
`<reason> (after N attempts)` (no suffix when only one attempt was made). TLS and DNS failures use short reasons (`tls: certificate expired`, `tls: unknown certificate authority`, `tls: hostname mismatch`, `dns: no such host`, `dns: timeout`, and so on); the original Go error is logged as `err_detail` on `probe.down` and is not sent to the API. A cycle can now take
up to `(retries+1) * timeout` plus backoff; a startup warning is logged if that exceeds
`interval_seconds`.
A probe's own `retries` (see Config) replaces `-retries` for that probe, in the check and in this warning; the startup `probe` line shows each probe's effective `retries`.
When a flag is not given, `PROBE_RETRIES` and `PROBE_RETRY_BASE` (same format as the flags,
e.g. `3` and `500ms`) set it instead: flag, then env, then the default. A blank value counts as
unset. An unparseable value exits 2 with `probe: PROBE_RETRIES: invalid value "..."`; an
out-of-range one fails the same check as the flag.
`-report-timeout` (default 10s) limits the time for one batch report to the API. When a flag is not given,
`PROBE_REPORT_TIMEOUT` (same format, e.g. `5s`) sets it instead: flag beats env beats default. A blank
value counts as unset. An unparseable or zero/negative value exits 2 with `probe: PROBE_REPORT_TIMEOUT: invalid value "..."`
(for parse errors) or the validation error on retries.
`-concurrency N` (default 10) caps how many checks run in parallel in a cycle; the rest wait for a free slot. It must be >= 1.
When a flag is not given, `PROBE_CONCURRENCY` sets it instead: flag beats env beats default. A blank value counts as unset;
an unparseable value exits 2 with `probe: PROBE_CONCURRENCY: invalid value "..."`, and a value below 1 fails the same check as the flag.
A check holds its slot for up to `(retries+1) * timeout`, so with a large config a cycle can take longer than `interval_seconds`.
The `probe cycle` log line has `concurrency` and `duration`.

`-max-buffer N` (default 1000) caps how many results are buffered in memory while the API is unreachable; the oldest are dropped beyond it. When the flag is not given, `PROBE_MAX_BUFFER` sets it instead: flag beats env beats default. A blank value counts as unset; an unparseable value exits 2 with `probe: PROBE_MAX_BUFFER: invalid value "..."`, and a value below 1 fails the same check as the flag. It must be >= 1. Larger values use more memory, and the buffer is lost on restart.
The effective values are on the `probe started` log line as `retries`, `retry_base`, `report_timeout`, `concurrency`, `max_buffer` and `version`.
Env: `PROBE_CONFIG_JSON` (the config itself, as JSON), `PROBE_CONFIG` (path to a config file), `TIDEPOOL_API_URL` (overrides `api_url`), `PROBE_RETRIES`, `PROBE_RETRY_BASE`, `PROBE_REPORT_TIMEOUT`, `PROBE_CONCURRENCY`, `PROBE_MAX_BUFFER`, `PROBE_LOG_LEVEL`, `PROBE_LOG_FORMAT`.

Config source, first match wins:
1. `-config <path>` given on the command line (the file), or `-config -` to read the JSON from stdin. A file literally named `-` must be passed as `./-`.
2. `PROBE_CONFIG_JSON`, when not blank. A blank value counts as unset.
3. `PROBE_CONFIG` (the file).

So when both env vars are set (as on ECS and in the Docker image, which bakes in `PROBE_CONFIG`), the JSON wins. Invalid JSON is an error (exit 2, prefixed `PROBE_CONFIG_JSON:`), and so is anything other than whitespace after the closing brace, in the file as well as in `PROBE_CONFIG_JSON`; it never falls back to the file. Validation is the same as for a file. With `-config -`, stdin is read to the end once (also for `-validate`, `-list` and `-print-config`); errors are prefixed `stdin:`, and empty or blank stdin is an error (`stdin: config is empty`, exit 2), never a fallback to the env vars. The startup log line `probe started` has `config_source` (`env:PROBE_CONFIG_JSON`, `stdin` or `file:<path>`); the JSON body is never logged.
Exit codes: `0` ok, `1` reporting failed in `-once` (API unreachable or 5xx), or, with `-fail-on-down`, any check still failing after its retries, `2` config error (also from `-validate`).
`-fail-on-down` only affects `-once` (it is ignored otherwise); a 4xx from the API still does not fail `-once`.
SIGINT/SIGTERM stop it gracefully.

## JSON output

`-json` (or `--json`) prints each probe result to stdout as one compact JSON object per
line (NDJSON), in config probe order, once per cycle, before reporting, so a failed
report does not suppress it:

```
{"probe":"api-health","service_id":1,"url":"http://api:3000/health","ok":true,"status_code":200,"latency_ms":12,"error":null,"checked_at":"2026-01-02T03:04:05Z","attempts":1}
```

Each line contains the probe result fields sent to `POST /probes/results` (`probe`, `service_id`, `url`, `ok`,
`status_code`, `latency_ms`, `error`, `checked_at`, and `p95_ms`; see `internal/check`), plus an `attempts` field
that is NOT sent to the API. The `attempts` field shows how many checks ran for this result: 1 means no retry,
higher numbers indicate retries after initial failure.
`p95_ms` is the nearest-rank 95th percentile of that probe's latencies over the last hour,
kept in memory (failed and timed-out checks count; "canceled" ones do not). It is omitted
when the probe has no samples in the window, and history is lost on restart. stdout carries
only these lines; logs stay on stderr. Exit codes are unchanged. On shutdown mid-cycle,
probes cut short ("canceled") are not printed. Without `-json`, nothing is written to stdout.

## Config

```json
{
  "api_url": "http://api:3000",
  "interval_seconds": 30,
  "batch_size": 100,
  "probes": [
    {"name": "api-health", "service_id": 1, "url": "http://api:3000/health",
     "timeout_seconds": 5, "expected_status": 200, "body_contains": "\"status\":\"ok\""}
  ]
}
```

- Top-level `timeout_seconds` (default 5; `0` means unset; negative is rejected) is the timeout of every probe without its own, and must still be <= each such probe's effective interval.
- `interval_seconds` defaults to 30, `batch_size` to 100 (max 100, the API limit).
- Per probe: `name` (non-empty, unique, max 100), `service_id` > 0, http/https `url`,
  `interval_seconds` (default: the global one), `timeout_seconds` (default: the top-level one, else 5; must be <= the
  probe's effective interval; keep intervals at or under 180s so the API-side probe-down
  window does not go stale: at startup and on reload the probe logs
  `probe interval exceeds API freshness window ... probe=<name>` for each probe whose
  effective interval is longer), `expected_status`: one entry or a list of entries
  that count as up, where an entry is a code (`200`) or a range string: `"1xx"` to `"5xx"` (lowercase `x`) or
  `"A-B"` (e.g. `"200-299"`, spaces around the numbers allowed, 100 <= A <= B <= 599), e.g. `"2xx"` or
  `[200, "300-399"]` (default, or `0`: any 2xx; each code 100-599; an empty list is rejected; a code in quotes
  such as `"200"` is rejected; an invalid range is listed with the other config problems as
  `expected_status "<value>" is not a valid range`), `method` (case-sensitive `GET` or `HEAD`, default GET), `max_redirects` (default 5; `0` means any redirect is a failure, so a login redirect is down; range 0-20), `body_contains` (default empty: no check), `body_not_contains` (default empty: no check), `headers` (default none: a map of request header names to string values), `retries` (optional integer 0-10; overrides `-retries`/`PROBE_RETRIES` for this probe, `0` disables retries for it; default: the global value), `max_latency_ms` (optional integer, 1 up to `timeout_seconds*1000`; default: no limit), `min_cert_days` (optional integer 1-365, https URLs only, rejected on http; fails the check with `tls: certificate expires in <n> days` when the leaf certificate expires sooner, `<n>` in whole days rounded down; retried like any failure; with redirects the certificate checked is the final hop's; default: no check).
- `max_latency_ms`: when set, a check whose response is otherwise up but took longer than this many milliseconds fails with `latency <n>ms exceeds max_latency_ms <m>` (`status_code` and the real `latency_ms` are still set). A status, read or body failure is reported first. Such a failure is retried like any other, so with retries it ends in `(after N attempts)`. The startup `probe` line shows each probe's `max_latency_ms` (0 when unset)
- `body_contains`: when set, the check also fails unless the response body contains this exact,
  case-sensitive string (not trimmed). Only the first 1 MiB of the body is read, so a string
  that appears only after 1 MiB fails. A status mismatch is reported first (`unexpected status
  <code> <text> (expected <set>)`, `<set>` as in `-list`, e.g. `unexpected status 503 Service Unavailable (expected 2xx)`); only a response with the expected status and without the string fails with
  `response body does not contain expected string` (`status_code` is still set). Such a failure
  is retried like any other, so with retries it ends in `(after N attempts)`. `body_contains` cannot be used with `method` HEAD (a HEAD response has no body).
- `body_not_contains`: when set, the check fails if the response body contains this exact,
  case-sensitive string (not trimmed). Only the first 1 MiB of the body is read. A status mismatch is reported first (`unexpected status ...`); only a response with the expected status and containing the string fails with `response body contains forbidden string` (`status_code` is still set). Such a failure is retried like any other, so with retries it ends in `(after N attempts)`. `body_not_contains` cannot be used with `method` HEAD (a HEAD response has no body).
- `headers`: extra request headers, for endpoints behind a virtual host or token check, e.g.
  `{"Host": "app.example.com", "X-Api-Key": "..."}`. `Host` sets the request's virtual host. Names must be valid
  header names and unique ignoring case; values must be non-empty without control characters.
  `User-Agent`, `Content-Length`, `Transfer-Encoding` and `Connection` are rejected (`User-Agent` stays
  `tidepool-probe/<version>`). On a redirect to a different host the custom headers (and the `Host` override) are
  dropped, so a token is not sent to another host; same-host redirects keep them. Values are never logged, put in
  errors or reported; the startup `probe` log line lists header names only. They are stored in the config in
  plaintext, so anyone who can read `PROBE_CONFIG_JSON` or the config file can read them. Probes that differ only in
  `headers` are separate checks and do not trigger the duplicate warning.
- Unknown fields and invalid values fail at startup with all problems listed.
- Two probes for the same `service_id` that check the same URL with the same
  `expected_status` (the same codes and ranges, in any order; `"2xx"` and `"200-299"` are the same range, but
  overlapping entries are not merged, so `[200, "2xx"]` and `"2xx"` differ) and `method` only log a warning (`duplicate
  probe url probe=<first> duplicate=<later> service_id=N url=...`, one line per later probe,
  each naming the first); the config still loads. URLs match after lowercasing scheme and host, dropping a default port (80/443),
  trailing slashes and the fragment; the query must match exactly. Probes that differ only in
  `expected_status` or `method` are separate checks and do not warn. Checked at startup (also with
  `-once`) and on every reload.

## Reload

`SIGHUP` re-reads the config file (`-config` or `$PROBE_CONFIG`) and replaces the whole
config: `api_url`, `batch_size`, intervals and probes (not `-retries`/`-retry-base`, nor
`PROBE_RETRIES`/`PROBE_RETRY_BASE`, which are read once at startup). `-interval` still replaces the
re-read file's `interval_seconds`. The
buffer is kept; new or changed probes run at once. An invalid file is logged
(`config reload failed err=...`) and the old config keeps running. A reload waits for the
running cycle to finish. With `$PROBE_CONFIG_JSON` or `-config -` there is nothing to re-read: SIGHUP logs
`SIGHUP ignored: config comes from PROBE_CONFIG_JSON` (or `...from stdin`) and does nothing.

Probes are scheduled on a tick equal to the gcd of all intervals (logged as `tick_seconds`),
so a probe can start up to one tick late.

## Behavior

Every interval (and once at start) each probe is fetched with GET concurrently (at most
`max_redirects` followed, default 5). The results are POSTed in batches to `{api_url}/probes/results`.

- Each flush is bounded by `-report-timeout` (default 10s), and the buffer is never locked during the network call.
  On SIGINT/SIGTERM mid-cycle, results already collected are buffered and flushed once
  (3s limit).
- API unreachable, 5xx or 429 (rate limit): logged, kept in an in-memory buffer (oldest dropped beyond
  `-max-buffer`, default 1000) and retried next tick. The buffer is lost on restart.
- Other API 4xx: logged and the batch is dropped (not retried). This does **not** make `-once`
  exit non-zero; a 429 does, like a 5xx. A 429 logs `report failed retry=true status=429`.

There is no authentication on the API; call it over the private network.

Checks (including followed redirects) and reports send `User-Agent: tidepool-probe/<version>`,
so probe traffic can be filtered in access logs. The version is the `Version` constant in
`internal/version`; bump it by hand with each release.

## Logs and alerting

`-log-level debug|info|warn|error` (default `info`, case-insensitive; anything else exits 2) sets the
minimum level logged. At `debug`, every check attempt logs `probe.attempt` (`probe`, `attempt`, `ok`, `status_code`, `latency_ms`, `error`), so retries are visible. At `warn`, `probe cycle`,
`probe.up`, `report ok`, `config reloaded` and the startup lines are hidden, so alerting on `probe.up`
stops working; `probe.down` stays. At `error` `probe.down` is hidden too. When the flag is not given,
`PROBE_LOG_LEVEL` sets it instead: flag beats env beats default. A blank value counts as unset, the value
is case-insensitive, and an invalid one exits 2 with `probe: PROBE_LOG_LEVEL: invalid value "..."`.
The `probe started` line shows the effective `log_level`.

`-log-format text|json` (default `text`, case-insensitive; anything else exits 2) picks slog text or JSON
lines on stderr. When the flag is not given, `PROBE_LOG_FORMAT` sets it instead: flag beats env beats default. A blank value counts as unset, the value is case-insensitive, and an invalid one exits 2 with `probe: PROBE_LOG_FORMAT: invalid value "..."`. The JSON uses the standard slog keys `time`, `level` and
`msg`, so the event name (`probe.down`) is in `msg`, not in an `event` key as in the API's logs; a shared query on
`event` will not match probe lines. Alerts matching the text form of `probe.down` or `probe.up` need rewriting
for deployments that switch to JSON. The `probe started` line shows the effective `log_format`.

Logs go to stderr: `probe cycle`, `config reloaded` (counts `added`, `removed`, `changed` plus `added_names`, `removed_names`, `changed_names` lists), `config reload failed`, `duplicate probe url`, `SIGHUP ignored`, `probe.down`, `probe.up`, `probe.slow`, `report ok accepted=N duration=…`, `report failed retry=true` (also `status=429`),
`report rejected dropped=N status=...` (these three lines carry `duration`, the time the batch POST took), `buffer overflow dropped=N`. The probe has no
listener or metrics. To alert on a dead probe, alert API-side on no results for a
(probe, service_id) for more than 3 intervals. `probe.down` is a Warn-level log when a probe fails (after retries), and `probe.up` is an Info-level log when it recovers, with `down_for` (a string such as `1m30s`, rounded to whole seconds) giving the time from the cycle that logged `probe.down` to the recovering cycle; `down_for` is absent if the probe's URL changed or the probe was removed in a reload while down, and after a restart it counts from the `probe.down` the restart logs again; use `docker compose logs probe | grep -e probe.down -e probe.up` to find when an endpoint started failing. `probe.slow` is a Warn-level log (so it survives `-log-level warn`) for a check that passed but took more than 80% of its timeout, with `probe`, `latency_ms` and `timeout_seconds`; it logs every cycle while the endpoint stays slow and does not change the result.

## Docker

```
docker build -t tidepool-probe probe/   # from the repo root
docker run -d -e TIDEPOOL_API_URL=http://api:3000 -v $PWD/probe.json:/etc/probe/config.json:ro tidepool-probe
```

The image is distroless (`static-debian12:nonroot`) with the static binary as entrypoint. The config
is read from `PROBE_CONFIG` (default `/etc/probe/config.json`); mount it read-only. Or skip the
mount and pass the config as `-e PROBE_CONFIG_JSON='{"api_url":...,"probes":[...]}'`, as ECS does; it
takes precedence over `PROBE_CONFIG`. There is no healthcheck, since the probe has no listener.
