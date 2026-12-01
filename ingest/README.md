# Tidepool ingest

Receives Prometheus Alertmanager and Grafana alert webhooks and opens, and later resolves, Tidepool
incidents through the existing API. Python 3.11, standard library only (no runtime dependencies).

| Route | Purpose |
| --- | --- |
| `POST /webhooks/alertmanager` | Alertmanager v4 webhook payload |
| `POST /webhooks/grafana` | Grafana unified alerting webhook payload |
| `GET /healthz` | `{"status":"ok"}`, 503 if the local SQLite file is unusable |

Webhook responses: `200 {"processed": n, "ignored": n}`; `400` for a body that is not a JSON object
with an `alerts` array; `413` above 1 MiB; `502` when the Tidepool API failed in a retryable way
(see Retries).

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `TIDEPOOL_API_URL` | required | Base URL of the Tidepool API, e.g. `http://localhost:3000` |
| `INGEST_PORT` | `8080` | Listen port |
| `INGEST_DB_PATH` | `ingest.sqlite` | SQLite file holding fingerprint -> incident |
| `INGEST_DEFAULT_SERVICE_ID` | unset | Service used when no label maps to one |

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
- A `resolved` alert acknowledges the incident, then resolves it (the API refuses to resolve a
  triggered non-SEV4 incident). 409 "already acknowledged" / "already resolved" are tolerated. A
  resolved alert for an unknown fingerprint is ignored. A later firing of the same fingerprint opens a
  new incident.
- An alert whose `fingerprint` is missing, empty or not a string gets a derived one,
  `derived:<sha256 of source + sorted-key JSON of labels>` (annotations and timestamps are not used, so
  redeliveries and the later `resolved` map to the same incident), and an `alert.fingerprint_derived`
  warning is logged. An alert with neither fingerprint nor labels is ignored (`no_fingerprint`), as is
  any alert with a status other than `firing`/`resolved`.

### Mapping (assumed defaults)

| Incident field | Source |
| --- | --- |
| service | label `tidepool_service_id` (positive int), else label `service` matched case-insensitively against `GET /services` names, else `INGEST_DEFAULT_SERVICE_ID`, else the alert is ignored and logged (`alert.ignored`, `reason=no_service`) |
| severity | label `severity`: `critical` SEV1; `error`/`high` SEV2; `warning` SEV3; `info`/`low` SEV4; anything else SEV3 |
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

## Logs

One JSON object per line on stdout: `startup`, `webhook.received`, `incident.opened`,
`incident.resolved`, `alert.ignored` (`reason`), `api.error`, `http.request`, `shutdown`. SIGTERM and
SIGINT stop the server gracefully and exit 0. No metrics or alerts exist yet; watch for `api.error`,
502s and `alert.ignored` with `reason=no_service`.

## Caveats

- The Tidepool API has no authentication (known gap): run ingest and the API on a private network
  only, and do not expose ingest publicly either.
- Single instance only: dedupe uses a process-wide lock plus a local SQLite file.
- If ingest crashes after the API created an incident but before the local row is written, the
  redelivery opens a duplicate. Closing that needs an idempotency key in the API.
- Fingerprints are not namespaced by source; Alertmanager and Grafana fingerprints share one table.
- The API rate limit (100 requests/min/IP) applies to ingest; a 429 is retried via 502.

## Docker

```
docker build -t tidepool-ingest ingest/   # from the repo root
docker run -d -v ingest-data:/data -e TIDEPOOL_API_URL=http://api:3000 tidepool-ingest
```

`TIDEPOOL_API_URL` is required; the container exits at startup without it. Defaults in the image:
`INGEST_PORT=8080`, `INGEST_DB_PATH=/data/ingest.sqlite`. It runs as a non-root user and the
`HEALTHCHECK` calls `/healthz`.
