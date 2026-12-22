# Tidepool ingest

Receives Prometheus Alertmanager, Grafana and PagerDuty alert webhooks and opens, and later resolves, Tidepool
incidents through the existing API. Python 3.11, standard library only (no runtime dependencies).

| Route | Purpose |
| --- | --- |
| `POST /webhooks/alertmanager` | Alertmanager v4 webhook payload |
| `POST /webhooks/grafana` | Grafana unified alerting webhook payload |
| `POST /webhooks/pagerduty` | PagerDuty Webhooks V3 event (`incident.triggered`, `incident.acknowledged`, `incident.resolved`) |
| `GET /healthz` (also `HEAD`: same status and headers, no body) | `{"status":"ok","open_fingerprints":<n>}` (`n` is the number of fingerprints in state open), `{"status":"db unavailable"}` with 503 if the local SQLite file is unusable; both carry `Cache-Control: no-store` |
| `GET /metrics` (also `HEAD`: same status and headers, no body) | Prometheus text format (`text/plain; version=0.0.4`): alert counters per source (see Metrics), with `Cache-Control: no-store`. `POST` is 405 |

Query strings in URLs are ignored when routing (e.g., `/webhooks/alertmanager?team=pay` matches `/webhooks/alertmanager`).

Webhook responses: `200 {"processed": n, "ignored": n}`; `202` for an unsupported PagerDuty event type; `400` for a body that is not a JSON object
with an `alerts` array; `401` for a bad PagerDuty signature; `503` for PagerDuty when `PAGERDUTY_WEBHOOK_SECRET` is unset; `413` above `INGEST_MAX_BODY_BYTES` (default 1 MiB); `405` for any other method, with `Allow: POST` (`Allow: GET, HEAD` on `/healthz` and `/metrics`, empty `Allow` on unknown paths); `502` when the Tidepool API failed in a retryable way
(see Retries).

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `TIDEPOOL_API_URL` | required; must start with `http://` or `https://` | Base URL of the Tidepool API, e.g. `http://localhost:3000` |
| `INGEST_PORT` | `8080` | Listen port (1-65535) |
| `INGEST_HOST` | `0.0.0.0` | Listen address; blank counts as unset. Must be an IPv4 literal (hostnames such as `localhost` and IPv6 are rejected); an invalid value makes ingest exit 2 at startup. Use `127.0.0.1` behind a sidecar. The image's `HEALTHCHECK` calls `127.0.0.1`, so it fails if this is set to any other specific address. The `startup` log line carries the bound `host` |
| `INGEST_DB_PATH` | `ingest.sqlite` | SQLite file holding fingerprint -> incident. Its directory (the current directory for a bare file name) must exist and be writable; otherwise ingest logs `startup.failed` with the `path` and exits 2. The directory is not created |
| `INGEST_DEFAULT_SERVICE_ID` | unset | Service used when no label maps to one |
| `PAGERDUTY_WEBHOOK_SECRET` | unset | Signing secret of the PagerDuty webhook subscription. Unset: `POST /webhooks/pagerduty` answers 503 |
| `PAGERDUTY_API_TOKEN` | unset | PagerDuty REST API token. Set: ingest creates, nightly and at startup, any PagerDuty service missing from Tidepool (matched by name, case-insensitively; `owner_team` is the first PD team, else `unassigned`). Existing services are never changed, and PagerDuty services whose status is `disabled` are not created. Unset: sync is off |
| `INGEST_PD_SYNC_HOUR_UTC` | `2` | Hour (0-23, UTC) of the daily sync |
| `PAGERDUTY_API_URL` | `https://api.pagerduty.com` | PagerDuty API base URL (for tests/EU region); must start with `http://` or `https://`, else ingest exits at startup |
| `INGEST_RETENTION_DAYS` | `30` | Forget resolved fingerprints this many days after they were resolved; `0` turns pruning off |
| `INGEST_PRUNE_INTERVAL_SECONDS` | `3600` | How often the pruner runs (it also runs once at startup) |
| `INGEST_SERVICES_CACHE_SECONDS` | `60` | How long the `GET /services` list is cached for matching the `service` label by name; a service created in Tidepool is not matched until it expires. `0` turns the cache off: every alert matched by name then calls the API, which counts against its 100 req/min per-IP limit (a 429 is retried via 502). Negative or non-numeric: ingest exits at startup |
| `INGEST_API_TIMEOUT_SECONDS` | `10` | Timeout, in whole seconds, for each call to the Tidepool API (`TIDEPOOL_API_URL`); it does not apply to PagerDuty calls, which keep their own 10 s. It is urllib's per-socket-operation timeout, not a total deadline. A timeout is retried via a 502 on the webhook. Zero, negative or non-numeric (including decimals): ingest exits at startup |
| `INGEST_DEFAULT_SEVERITY` | `SEV3` | Severity used when an alert's `severity` label is missing or not recognised (SEV1-SEV4), case-insensitive. An invalid value makes ingest exit 2 at startup |
| `INGEST_MAX_BODY_BYTES` | `1048576` | Largest accepted request body in bytes; a larger `Content-Length` gets `413`. Must be a positive integer; zero, negative or non-numeric (including decimals): ingest exits at startup |
| `INGEST_LOG_LEVEL` | `info` | Log level (debug, info, warning, error), case-insensitive. An invalid value makes ingest exit at startup |

## Run and test

```
python3 -m venv /tmp/venv && /tmp/venv/bin/pip install -e 'ingest[dev]'   # from the repo root
cd ingest
TIDEPOOL_API_URL=http://localhost:3000 /tmp/venv/bin/python -m ingest
/tmp/venv/bin/pytest
/tmp/venv/bin/ruff check .
/tmp/venv/bin/ruff format --check .
```

Tests run a fake Tidepool API in-process and never use a real network.

## Behaviour

- A `firing` alert whose `fingerprint` is unknown (or was resolved) opens an incident with
  `POST /incidents`. A repeated firing for an open fingerprint does nothing, so redeliveries are safe.
- When a firing alert opens an incident and has a non-empty `description` annotation, ingest posts it
  (trimmed, cut to 2000 characters) as the incident's first timeline note with
  `POST /incidents/:id/timeline`, author `tidepool-ingest`. Duplicate firings and resolves post no
  description note.
  When the alert has a `generatorURL` (a non-empty single-line string, trimmed), the first note also
  gets `Source: <url>` on its own line, and a note is posted even without a description. The 2000
  limit covers the whole note: the description is shortened, never the Source line. A URL too long to
  fit is left out and `incident.source_url_too_long` is logged.
  The note is best-effort: if the post fails, the alert still counts as processed and
  `incident.note_failed` is logged; the note is not retried. PagerDuty alerts get no description note.
  After opening, ingest also sets the tag `source:<alertmanager|grafana|pagerduty>` with `PUT /incidents/:id/tags`; a failure logs `incident.tag_failed` and is not retried.
- A `resolved` alert acknowledges the incident, then resolves it (the API refuses to resolve a
  triggered non-SEV4 incident). The resolve carries a timeline note naming the source and the
  fingerprint as stored, such as `Resolved by Alertmanager alert <fingerprint>`, `Resolved by Grafana
  alert derived:<sha256>` or `Resolved by PagerDuty alert pagerduty:<id>`; a fingerprint too long for
  the API's 1000-character note limit is cut with `…`. The API records the note only if that call
  resolved the incident. 409 "already acknowledged" / "already resolved" are tolerated. A
  resolved alert for an unknown fingerprint is ignored. A later firing of the same fingerprint opens a
  new incident.
- An `acknowledged` alert (PagerDuty `incident.acknowledged`) acknowledges the open incident; 409 is tolerated and the mapping stays open. It never opens an incident: an unknown or already-resolved fingerprint is ignored (`unknown_fingerprint`), and a 404 from the API is ignored (`incident_missing`) with the mapping left open.
- An alert whose `fingerprint` is missing, empty or not a string gets a derived one,
  `derived:<sha256 of source + sorted-key JSON of labels and generatorURL>` (annotations and timestamps
  are not used, and generatorURL tells rules with equal labels apart, so redeliveries and the later `resolved` map to the same incident), and an `alert.fingerprint_derived`
  warning is logged. An alert with neither fingerprint nor labels is ignored (`no_fingerprint`), as is
  any alert with a status other than `firing`/`resolved`.

- Resolved fingerprints older than `INGEST_RETENTION_DAYS` (measured from when they were resolved) are
  deleted by a background thread, in small batches so webhooks are not blocked. Open fingerprints are
  never pruned. After that, a firing alert with the same fingerprint opens a new incident, and a late
  duplicate `resolved` is ignored as unknown. The SQLite file does not shrink (no `VACUUM`); freed
  space is reused, so it stops growing.
- Requests to the Tidepool API and to PagerDuty send `User-Agent: tidepool-ingest/<version>`, so
  ingest traffic can be told apart in access logs. The version is `__version__` in
  `src/ingest/__init__.py`, which is also the package version.

### PagerDuty

The body is converted into the alert shape above, so dedupe, ack-then-resolve and retries behave the same.

- `incident.triggered` is `firing`, `incident.acknowledged` is `acknowledged`, `incident.resolved` is `resolved`; the fingerprint is `pagerduty:<data.id>`. A blank or missing `data.id` is ignored (`no_fingerprint`).
- Any other `event_type` answers `202 {"processed": 0, "ignored": 1}` and logs `alert.ignored` with `reason=unsupported_event` and the `event_type`.
- Severity: `data.priority.summary` P1 SEV1, P2 SEV2, P3 SEV3, P4/P5 SEV4; otherwise `urgency` high SEV2, low SEV3; anything else (including no priority or urgency) the default severity (SEV3 unless `INGEST_DEFAULT_SEVERITY` is set).
- Title is `data.title` (else `PagerDuty incident <id>`). `data.service.summary` is used as the `service` label: matched against `GET /services` names, else `INGEST_DEFAULT_SERVICE_ID`.
- A body that is not an object with an `event` object (string `event_type`, object `data`) is `400 {"error": "body must be a PagerDuty v3 webhook event"}`.
- `X-PagerDuty-Signature` is verified against the raw body (HMAC-SHA256 with `PAGERDUTY_WEBHOOK_SECRET`; any listed `v1=` value may match, other versions are ignored) before the body is parsed. A missing or bad signature is `401 {"error": "invalid signature"}`; an unset secret is `503` (fail closed).

### Mapping (assumed defaults)

| Incident field | Source |
| --- | --- |
| service | label `tidepool_service_id` (positive int; a non-empty value that is not one is skipped and logs an `alert.service_id_invalid` warning with `source`, `fingerprint` and `value`), else label `service` matched case-insensitively against `GET /services` names, else `INGEST_DEFAULT_SERVICE_ID`, else the alert is ignored and logged (`alert.ignored`, `reason=no_service`; the line carries the alert's raw `service` and `tidepool_service_id` label values, `null` when absent) |
| severity | label `severity`: `critical` SEV1; `error`/`high`/`major` SEV2; `warning`/`medium` SEV3; `info`/`low`/`minor` SEV4; `sev1`–`sev4` and `p1`–`p4` SEV1–SEV4; matching is case-insensitive; a missing label or anything else (including `p5`) the default severity (SEV3 unless `INGEST_DEFAULT_SEVERITY` is set); an unrecognised label logs `alert.severity_unmapped` |
| title | annotation `summary`, else label `alertname`, else `Alert <fingerprint>`; trimmed, cut to 200 characters |

> **Keep summaries public-safe.** The incident title is shown publicly on the status page once an
> incident has public updates. Do not put hostnames, customer names or other internal details in
> `summary` or `alertname`.

### Retries

If the API answers 5xx or 429, or cannot be reached, while opening or resolving, ingest records
nothing for that alert and answers `502` so the sender retries. Other alerts in the same payload are
still processed and recorded, and redelivery skips them. Other 4xx errors (for example an unknown
`INGEST_DEFAULT_SERVICE_ID`) will not succeed on retry, so the alert is ignored and logged at error
level with a 200. A fingerprint is never stored without an incident id.

### Sender configuration

Alertmanager:

```yaml
receivers:
  - name: tidepool
    webhook_configs:
      - url: http://ingest:8080/webhooks/alertmanager
        send_resolved: true
```

Grafana: add a contact point of type Webhook with URL `http://ingest:8080/webhooks/grafana`
(POST, JSON).

PagerDuty: add a Webhooks V3 subscription to URL `http://ingest:8080/webhooks/pagerduty` for the `incident.triggered`, `incident.acknowledged` and `incident.resolved` events (an existing subscription must be edited to add `incident.acknowledged`, or no acknowledge events arrive), and put the subscription's signing secret in `PAGERDUTY_WEBHOOK_SECRET`.

## Logs

One JSON object per line on stdout: `startup`, `webhook.received` (`source`, `alerts`, `firing`, `resolved`, and for Alertmanager only `receiver`: cut to 200 characters, `null` if absent or not a string; alert status is matched case-insensitively; `firing + resolved` can be less than `alerts` because `acknowledged` alerts count in neither and other statuses are ignored as `alert.ignored` `reason=bad_status`; an unsupported PagerDuty event logs `alerts=1`, `firing=0`, `resolved=0`), `incident.opened`,
`incident.acknowledged` (`fingerprint`, `incident_id`), `incident.resolved` (`incident.opened` and `incident.resolved` both carry `source`: `alertmanager`, `grafana` or `pagerduty`; on resolve, the source of the resolving webhook), `incident.note_failed` (warning; `incident_id`, `fingerprint`, `op`, `status`, `retryable`), `incident.tag_failed` (warning; same fields plus `source`), `incident.source_url_too_long` (warning; `incident_id`, `fingerprint`, `length`), `alert.ignored` (`reason`; `service_archived` carries `service_id`), `webhook.rejected` (warning; `source`, `reason`: `secret_unset`, `missing_signature`, `bad_signature`, `invalid_json`, `bad_shape`, `body_too_large` or `invalid_content_length`), `pagerduty.secret_missing` (startup warning), `pagerduty.sync_disabled` (startup warning), `pagerduty.service_created` (`name`, `owner_team`, `teams`, `tidepool_id`), `pagerduty.service_failed` (warning), `pagerduty.sync_done` (`seen`, `created`, `existing`, `failed`, `skipped_disabled`, `duration_ms`; `seen` includes disabled services, which are counted in `skipped_disabled` and neither created nor counted as `existing`), `pagerduty.sync_failed` (warning; `error` says `PAGERDUTY_API_TOKEN rejected` on HTTP 401/403), `api.error`, `store.pruned` (`deleted`, `remaining`, `retention_days`, `duration_ms`; every run), `store.prune_failed` (warning), `store.prune_disabled`, `config.services_cache` (`seconds`; at startup), `http.request` (`method`, `path`, `status`, `duration_ms`, `user_agent`: the caller's User-Agent cut to 200 characters, `null` if absent), `signal` (`signal`: `SIGTERM` or `SIGINT`), `shutdown`. SIGTERM and
SIGINT stop the server gracefully and exit 0. No alerts exist yet; watch for `api.error`,
502s and `alert.ignored` with `reason=no_service` or `reason=service_archived`, or the counters below.

## Metrics

`GET /metrics` serves three alert counters, each with a `source` label (`alertmanager`, `grafana`, `pagerduty`;
every series starts at 0):

| Metric | Counts alerts that |
| --- | --- |
| `ingest_alerts_processed_total` | opened or resolved an incident |
| `ingest_alerts_ignored_total` | were ignored: duplicate firing, unknown fingerprint, no service, no fingerprint, bad status, rejected by the API with a non-retryable 4xx (including archived service), or an unsupported PagerDuty event (202). No `reason` label; the `alert.ignored` log has it |
| `ingest_alerts_failed_total` | were not recorded because the API failed in a retryable way (the 502 case, see Retries) |

`ingest_webhooks_rejected_total{source="…",reason="…"}` counts webhooks rejected before any alert was read, one per `webhook.rejected` log line; `reason` is `secret_unset`, `missing_signature`, `bad_signature`, `invalid_json`, `bad_shape`, `body_too_large` or `invalid_content_length` (every source and reason pair starts at 0). Unknown paths (404) and wrong methods (405) are not counted.

`ingest_build_info{version="…"}` is a gauge that is always 1; `version` is the running ingest package version.

Counters live in memory and reset when ingest restarts (`rate()`/`increase()` handle that). `/metrics` has no authentication, like `/healthz`;
keep ingest on a private network.

## Caveats

- The Tidepool API has no authentication (known gap): run ingest and the API on a private network
  only, and do not expose ingest publicly either.
- Single instance only: dedupe uses a process-wide lock plus a local SQLite file.
- If ingest crashes after the API created an incident but before the local row is written, the
  redelivery opens a duplicate. Closing that needs an idempotency key in the API.
- Fingerprints are not namespaced by source (PagerDuty ones carry a `pagerduty:` prefix); Alertmanager and Grafana fingerprints share one table.
- The API rate limit (100 requests/min/IP) applies to ingest; a 429 is retried via 502.

## Docker

```
docker build -t tidepool-ingest ingest/   # from the repo root
docker run -d -v ingest-data:/data -e TIDEPOOL_API_URL=http://api:3000 tidepool-ingest
```

`TIDEPOOL_API_URL` is required; the container exits at startup if it is missing or does not start with `http://` or `https://`. Defaults in the image:
`INGEST_PORT=8080`, `INGEST_DB_PATH=/data/ingest.sqlite`. It runs as a non-root user and the
`HEALTHCHECK` calls `/healthz`.
