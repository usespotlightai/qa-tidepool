# Tidepool on-call runbook

Four components: **api** (:3000), **web** (:8081 in compose, proxies `/api/*`), **ingest** (:8080), **probe** (no port).
Commands assume the compose stack on localhost (`docker-compose.yml`). Detail lives in [README.md](README.md), [ingest/README.md](ingest/README.md), [probe/README.md](probe/README.md), [deploy/terraform/README.md](deploy/terraform/README.md).

**Escalate to:** `<team/rotation: unverified, not defined anywhere in this repo>`. Fill this in.

## 1. Is it healthy?

| Component | Check | Healthy output |
| --- | --- | --- |
| api | `curl -s localhost:3000/healthz` | `{"status":"ok","db":"ok","version":"<x.y.z>"}`; 503 `{"status":"error","db":"down","version":"<x.y.z>"}` if SQLite is unusable |
| api | `curl -s localhost:3000/health` | `{"ok":true,"status":"ok","version":"..."}` (the only place the version appears; there is no `/version`) |
| web | `curl -s localhost:8081/healthz` | `ok` |
| api | `curl -sI localhost:3000/slo` | `x-content-type-options: nosniff` and `vary: Accept-Encoding` and `x-frame-options: DENY` headers (also on a 400, e.g. `?limit=0`) |
| ingest | `curl -s localhost:8080/healthz` | `{"status":"ok","open_fingerprints":<n>,"version":"<x.y.z>"}`; 503 `{"status":"db unavailable","version":"<x.y.z>"}` if its SQLite file (`INGEST_DB_PATH`, `/data/ingest.sqlite` in the image) is unusable |
| probe | `docker compose logs --tail=20 probe` | a `probe cycle probes=N up=N down=N recovered=N buffered=0` line about every `interval_seconds` (default 30), and `report ok accepted=N duration=…` (a `duration` that keeps rising means the API is slowing before reports time out) |

- `GET /healthz` always sends `Cache-Control: no-store`, also on the 503. Check: `curl -sI localhost:3000/healthz | grep -i cache-control` (and again with SQLite unusable for the 503). There is no log line or metric for the header; the 503 still logs the existing `console.error`. `GET /healthz/ping` (and HEAD) also sends `no-store`. Check: `curl -sI localhost:3000/healthz/ping | grep -i cache-control`; no log line or metric for it either. To read the build version, run `curl -s localhost:3000/healthz | jq -r .version`.
- `GET /public/incidents` always sends `Cache-Control: no-store`, also on 400. Check: `curl -sI localhost:3000/public/incidents | grep -i cache-control` (and again with `?service_id=0` for the 400). There is no log line or metric for the header.
- `GET /reports/volume` and `GET /reports/response-times` always send `Cache-Control: no-store`, also on 400. Check: `curl -sI localhost:3000/reports/volume | grep -i cache-control` and the same for `/reports/response-times` (and again with `?days=0` for the 400). There is no log line or metric for the header; the existing `reports/volume … ms=` and `reports.response_times … ms=` lines still log on 200 only.
- `GET /reports/incidents.csv` always sends `Cache-Control: no-store`, also on 400. Check: `curl -sI 'localhost:3000/reports/incidents.csv?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z' | grep -i cache-control` (and again with no query for the 400). There is no log line or metric for the header; the existing `reports.incidents_csv … ms=` line still logs on 200 only.
- `GET /reports/weekly` always sends `Cache-Control: no-store`, also on 400. Check: `curl -sI localhost:3000/reports/weekly | grep -i cache-control` (and again with `?week=bad` for the 400). There is no log line or metric for the header; the existing `reports.weekly … ms=` line still logs on 200 only.
- `GET /reports/incidents.csv` takes a repeatable `status` (`triggered`, `acknowledged`, `resolved`; values ORed, ANDed with the other filters). Check: `curl -s 'localhost:3000/reports/incidents.csv?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&status=triggered&status=resolved'`. The signal is the `reports.incidents_csv` log line, which carries `status=<a|b|->` before `ms=` (`-` when absent). A 400 naming `status` means an unknown value (wrong case, comma list or empty); a 400 logs nothing. There is no metric or alert.
- `GET /reports/incidents.csv` takes a repeatable `tag` (values ORed, ANDed with the other filters). Check: `curl -s 'localhost:3000/reports/incidents.csv?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&tag=database'`. The `reports.incidents_csv` log line carries `tag=<a|b|->` before `ms=`. A 400 naming `tag` means a malformed value; a 400 logs nothing.
- Open alert count on ingest: `curl -s localhost:8080/healthz | jq .open_fingerprints`. Ingest build version: `curl -s localhost:8080/healthz | jq -r .version`.
- `/health`, `/healthz` and `/healthz/ping` on the api are exempt from the rate limit. api, web and ingest have a Docker `HEALTHCHECK`; `docker compose ps` shows `healthy`.
- **probe** has no listener, no healthcheck and no shell (distroless). Dead probe = no new `probe cycle` lines, or no fresh results on the api: `curl -s localhost:3000/probes` returns the latest result per (probe, service_id) with `checked_at` and `received_at`. Treat no results for more than 3 intervals as dead. `GET /probes` always sends `Cache-Control: no-store`, also on the 400. Check: `curl -sI localhost:3000/probes | grep -i cache-control` (and again with `?service_id=abc` for the 400). There is no log line or metric for the header; the existing `probes.listed` line still logs on 200. There is no `GET /probes/results` (only `POST`).
- Probe starts with `probe started probes=N interval_seconds=N version=<x.y.z>`. Exit code 2 = bad config (see mode 4).
- `GET /postmortems` always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `Vary: Accept-Encoding`, also on 304 and 400. Check: `curl -sI localhost:3000/postmortems | grep -i -e cache-control -e x-content-type-options -e referrer-policy -e vary` (and again with `-H 'If-None-Match: <etag>'` for the 304 and with `?limit=0` for the 400). There is no log line or metric for the headers. It takes an optional `since` (ISO-8601 with an offset; encode `+` as `%2B`): only postmortems created at or after it, inclusive; `X-Total-Count` is counted after `since` and before `limit`. A bad, offset-less or date-only `since` is a 400 `invalid request` naming `since`. The `postmortems.listed` and `postmortems.not_modified` log lines carry `since=<UTC ISO|->` (`-` when absent); a 400 logs neither. There is no metric or alert for it.
- `GET /postmortems/:id` sends a weak `ETag` hashed from the whole body (action items included) and answers a matching `If-None-Match` with 304 (never on a 404). It logs `postmortem.fetched id=<id> action_items=<n>` (200) and `postmortem.not_modified id=<id>` (304). Check: `curl -si localhost:3000/postmortems/<id> | grep -i etag`, then repeat with `-H 'If-None-Match: <etag>'` and expect 304. There is no metric or alert for it.
- `GET /services` sends a weak `ETag` hashed from the body and answers a matching `If-None-Match` with 304 (never on a 400), and always sends `Cache-Control: no-store` (also on 304 and 400; check `curl -sI localhost:3000/services | grep -i cache-control`). It logs `services.listed count=<n>` (200) and `services.not_modified count=<n>` (304). Check: `curl -si localhost:3000/services | grep -i etag`, then repeat with `-H 'If-None-Match: <etag>'` and expect 304. There is no metric or alert for it.
- `GET /tags` sends a weak `ETag` hashed from the body and answers a matching `If-None-Match` with 304 (never on a 400), and always sends `Cache-Control: no-store` (also on 304 and 400). It logs `tags.listed count=<n> q_len=<n|-> sort=<name|count>` (200) and `tags.not_modified count=<n> q_len=<n|-> sort=<name|count>` (304); a rejected `sort` logs a `tags.invalid_sort value=…` warning (400). Check the sort: `curl -s 'localhost:3000/tags?sort=count'` is ordered by count and `?sort=x` is a 400. Check: `curl -si localhost:3000/tags | grep -i etag`, then repeat with `-H 'If-None-Match: <etag>'` and expect 304. There is no metric or alert for it.
- `GET /incidents` takes an optional `since` (inclusive ISO-8601 lower bound with an offset; encode `+` as `%2B`), ANDed with `created_after` so the later bound wins. Check: `curl 'localhost:3000/incidents?since=2026-01-01T00:00:00Z'`. The signal is the log line `incidents.list since=<iso|-> created_after=… created_before=…`. A 400 naming `since` means bad input (bad, offset-less, empty or repeated value, or after `created_before`). There is no metric or alert.
- `GET /incidents` takes an optional `q`, a trimmed, case-insensitive substring of the title (`%` and `_` literal), combined with the other filters; `X-Total-Count` counts the matches. Check: `curl -si 'localhost:3000/incidents?q=foo' | grep -i x-total-count` (and `?q=%20` for the 400 `invalid request` naming `q`; blank, empty, repeated or over 200 characters). The `incidents.list` and `incidents.list.legacy` log lines carry `q_len=<n|->` (the length only, never the text). There is no metric or alert.
- `GET /incidents` also always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 400 (bare and paged). Check: `curl -sI localhost:3000/incidents | grep -i -e cache-control -e x-content-type-options`. There is no log line or metric for it.
- `GET /incidents` also sends `Vary: Accept-Encoding` on 200, 304 and 400. Check: `curl -sI -H 'Accept-Encoding: gzip' localhost:3000/incidents | grep -i vary` (and again with `-H 'If-None-Match: <etag>'` for the 304). There is no log line or metric for it.
- `GET /services/:id/alerts` always sends `X-Content-Type-Options: nosniff` (and `Cache-Control: no-store`), also on 400 and 404. Check: `curl -sI localhost:3000/services/<id>/alerts | grep -i -e cache-control -e x-content-type-options`. There is no log line or metric for it.
- `GET /services/:id/alerts` also always sends `Vary: Accept-Encoding` (200, 304, 400 and 404). Check: `curl -sI localhost:3000/services/<id>/alerts | grep -i vary`. There is no log line or metric for it.
- `POST /oncall/:team/rotation` refuses a person name over 100 characters (after trimming) with a 400 `invalid request`; the issue path is `["people", <index>]`. It shows as a `validation.rejected method=POST path=/oncall/:team/rotation issues=<n>` log line (the name is not logged). There is no metric or alert.
- `GET /services/:id/alerts` takes an optional `limit` (integer 1..100, applied after `order`); out-of-range or non-integer values give 400 `invalid request` with "limit must be between 1 and 100". `X-Total-Count` is the number matching `since`, before `limit`. Without `limit` nothing changes. The `alerts.list` log line gains `limit=` and `total=`; 400s show as `validation.rejected` lines.
- `GET /maintenance/overlaps` always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 400. Check: `curl -si 'localhost:3000/maintenance/overlaps?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z' | grep -i -e cache-control -e x-content-type-options` (and a request without `to`). There is no metric for it; the existing `maintenance.overlaps from=… to=… count=…` log line only shows the route was hit.
- `GET /teams/:team/channels` always sends `X-Content-Type-Options: nosniff`, also on 304 and 400 (not on the other channel routes). Check: `curl -sI localhost:3000/teams/<team>/channels | grep -i -e x-content-type-options -e content-language` (`Content-Language: en` on 200 and 304 only). The route also sends `Vary: Accept-Encoding` and `Cross-Origin-Resource-Policy: same-origin` on 200, 304 and 400; add `-e vary -e cross-origin-resource-policy` to the grep. There is no log line or metric for these headers. Every successful list (200 or 304) logs one info line, `channels.list team=<t> ... count=<n> ms=<whole ms>` (the request duration), to the API's stdout (`channels.not_modified` follows it on a 304); there is no metric or alert.
- `GET /teams/:team/channels` sends `X-Total-Count`, the channels matching `kind` and `since` before `limit` and `offset`, on 200 and 304 (`0` for an unknown team). Check: `curl -sI localhost:3000/teams/<team>/channels | grep -i x-total-count`. The `channels.list` and `channels.not_modified` log lines carry `total=<n>`; compare with `count=`. There is no metric or alert.
- `POST /teams/:team/channels` sends `Location: /teams/<team>/channels/<id>` (team URL-encoded) with the 201, none on an error response. Check: `curl -si -X POST localhost:3000/teams/<team>/channels -H 'content-type: application/json' -d '{"kind":"email","address":"a@example.com"}' | grep -i '^location'`. The `channel.created` log line is unchanged; there is no metric or alert.
- `GET /probes` sends `X-Total-Count` on a 200, the number of rows returned (one per probe and service; with `?service_id=`, that service's only). It is absent on 400. Check: `curl -sI localhost:3000/probes | grep -i x-total-count`. The `probes.listed` log line's `count=` should match it. There is no metric or alert.
- `GET /metrics` logs one line per 200 to the API's stdout: `metrics.listed from=<iso> to=<iso> service_id=<id|-> days=<n|-> services=<n> ms=<whole ms>` (the request duration). Check: `docker logs <api> | grep metrics.listed`. A 404 logs `metrics.service_not_found` and a 400 logs no `metrics.listed` line. There is no metric or alert.
- `GET /metrics` always sends `Cache-Control: no-store`, also on 400 and 404, so a proxy cannot cache the body and freeze `uptime_seconds`. Check: `curl -si 'localhost:3000/metrics' | grep -i cache-control` and the same with `?service_id=999999` (404) and `?from=bad` (400). There is no log line or metric for it.
- `GET /incidents/:id/public-updates` always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Vary: Accept-Encoding`, also on 304, 400 and 404 (not on `POST`). Check: `curl -sI localhost:3000/incidents/1/public-updates | grep -i -e cache-control -e x-content-type-options -e vary` (and an unknown id). There is no log line or metric for it.
- `GET /incidents/:id/timeline` always sends `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`, also on 304, 400 and 404 (not on `POST`); ETag/304 revalidation still works. Check: `curl -sI localhost:3000/incidents/<id>/timeline | grep -i -e x-content-type-options -e cache-control -e content-language` (`Content-Language: en` on 200 and 304 only). There is no log line or metric for the headers. Each 200 logs one info line `incident.timeline_list incident_id=<id> count=<n>`, where `n` is the number of entries returned (after `since` and `limit`); 304, 400 and 404 do not log it. Check: `docker logs <api> | grep incident.timeline_list`. It is a log-search signal only; there is no metric or alert for it.
- `POST /incidents/:id/timeline` logs `incident.timeline_note_added incident_id=<id> length=<n>` on each 201, where `n` is the length of the stored (trimmed) note; the note text and author are never logged (a missing author defaults to the `X-Tidepool-User` header; a header over 100 characters gives a 400 `validation.rejected`), and 400, 404 and 415 log no such line. Check: `docker logs <api> | grep incident.timeline_note_added`. No metric or alert.
- `POST /incidents` logs `incident.severity_cap_bypassed incident=<id> service=<id> severity=<SEV1|SEV2> window=<id>` on a 201 when `force_severity` skipped a cap that an active maintenance window would have applied; forced requests with no active window, or SEV3/SEV4, log nothing. Check: `docker logs <api> | grep incident.severity_cap_bypassed`. No metric or alert.
- `PUT /incidents/:id/watchers` logs `incident.watchers_set incident=<id> count=<n> changed=<bool> added=<n> removed=<n>` and, when addresses are added or removed, writes a `watchers:` timeline note. Check: `docker logs <api> | grep incident.watchers_set`. No metric or alert.
- `GET /incidents?watcher=` adds `watcher_set=<bool>` to the `incidents.list*` log lines (the address is not logged). Check: `docker logs <api> | grep incidents.list | grep watcher_set=true`. A bad value is a 400 naming `watcher`. No metric or alert.
- `GET /postmortems/:id/action-items` sends `Content-Language: en` on 200 and 304 only (absent on 400 and 404). Check: `curl -si localhost:3000/postmortems/<id>/action-items | grep -i content-language`, then repeat with `-H 'If-None-Match: <etag>'` for the 304. There is no log line or metric for it; the existing `postmortem_action_items.listed` and `postmortem_action_items.not_modified` lines show which branch ran.
- `PATCH /action-items/:id` with an empty or whitespace-only `title` returns 400 `invalid request` and changes nothing, even if `status` or other fields in the body are valid. A rejected PATCH logs no `action_item.updated` line. There is no other log line or metric for it.
- `GET /webhooks` sends `X-Total-Count` (the number of subscriptions matching the filters) on a 200, not on a 400. Check: `curl -sI localhost:3000/webhooks | grep -i x-total-count`. It logs `webhooks.listed` with count and filters (service_id, paused, event_type only when given, never URLs). Check: `docker logs <api> | grep webhooks.listed`.
- `GET /webhooks/:id` always sends `Cache-Control: no-store`, also on 404. Check: `curl -sI localhost:3000/webhooks/<id> | grep -i cache-control` (and an unknown id). There is no log line or metric for it.
- `GET /oncall`, `GET /oncall/:team` and `GET /oncall/:team/next` always send `X-Content-Type-Options: nosniff` (and `Cache-Control: no-store`), also on 304 and 404 (not on `POST`/`DELETE` rotation). Check: `curl -sI localhost:3000/oncall | grep -i -e cache-control -e x-content-type-options` and the same for `/oncall/<team>` and `/oncall/<team>/next` (and an unknown team for the 404, and `/oncall` again with `-H 'If-None-Match: <etag>'` for the 304). There is no log line or metric for it.
- `GET /services/:id/rotation` and `GET /services/:id/on-call` always send `Cache-Control: no-store`, also on 404 (not on `PUT`/`DELETE` rotation). Check: `curl -sI localhost:3000/services/<id>/rotation | grep -i cache-control` and the same for `/on-call` (and an unknown id). There is no log line or metric for it.
- `GET /incidents/:id/escalations` always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`, also on 404. Check: `curl -sI localhost:3000/incidents/<id>/escalations | grep -i -e cache-control -e x-content-type-options -e x-frame-options` (and an unknown id). There is no metric for it. Each 200 logs `incident.escalations_list incident_id=<id> order=<asc|desc> count=<n>`; a bad `order` is a 400 and logs `incident.escalations_rejected incident_id=<id> reason=bad_order`. Check: `docker logs <api> | grep incident.escalations_`.
- `GET /services/:id/maintenance` always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 304, 400 and 404, and `Vary: Accept-Encoding` on 200 and 304, and `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer` and `Cross-Origin-Resource-Policy: same-origin` on 200, 304, 400 and 404. Check: `curl -sI localhost:3000/services/<id>/maintenance | grep -i -e cache-control -e x-content-type-options -e vary -e x-frame-options -e referrer-policy -e cross-origin-resource-policy` (an unknown id, and again with `-H 'If-None-Match: <etag>'` for the 304). There is no log line or metric for it.
- `GET /maintenance` always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`, also on 304 and 400, and `Vary: Accept-Encoding` on 200 and 304. Check: `curl -sI localhost:3000/maintenance | grep -i -e cache-control -e x-content-type-options -e x-frame-options -e vary` (and `curl -si 'localhost:3000/maintenance?limit=0'` for the 400, and again with `-H 'If-None-Match: <etag>'` for the 304). There is no log line or metric for it.
- `GET /maintenance/:id` always sends `X-Content-Type-Options: nosniff`, also on 404 (not on `PATCH` or `POST .../cancel`). Check: `curl -sI localhost:3000/maintenance/<id> | grep -i x-content-type-options` (and an unknown id). There is no log line or metric for it.
- `GET /incidents/:id/export` always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 400 and 404 and with `?format=md`. Check: `curl -sI localhost:3000/incidents/<id>/export | grep -i -e cache-control -e x-content-type-options` (and an unknown id). There is no metric or alert for it. Each successful export logs one info line `incident.exported ... escalations=<n> ... ms=<n>`, where `n` is the whole-millisecond request duration; 400 and 404 do not log it. Check: `docker logs <api> | grep incident.exported`.

## 2. Top failure modes

### 1. Ingest answers 502 / logs `api.error`
- **Symptom:** Alertmanager/Grafana report webhook failures; incidents are not opened.
- **Confirm:** `docker compose logs ingest | grep '"event": *"api.error"'` (fields `op`, `status`, `retryable`). Then `curl -s localhost:3000/healthz`.
- **Do:** restore the api. 5xx, 429 and unreachable are `retryable=true`: ingest records nothing and the sender retries, so redelivery is safe. 429 means the api rate limit (100 req/min per IP, `Retry-After` header) was hit; wait it out and find the noisy client. If ingest runs with `INGEST_SERVICES_CACHE_SECONDS=0`, every alert matched by `service` name also calls `GET /services`; set it back above 0 (default 60) to cut ingest's calls. `retryable=false` (other 4xx, e.g. bad `INGEST_DEFAULT_SERVICE_ID`) is not retried: the alert is ignored with a 200, so fix the config.
- **Missing description note:** a new incident lacks the alert's description as its first timeline note. `docker compose logs ingest | grep incident.note_failed` (fields `incident_id`, `op`, `status`, `retryable`). The note is best-effort and not retried; the incident and alert are fine. Add it by hand with `POST /incidents/<id>/timeline` if needed.
- **Missing source tag:** a new ingest incident lacks its `source:<alertmanager|grafana|pagerduty>` tag. `docker compose logs ingest | grep incident.tag_failed` (fields `incident_id`, `op`, `status`, `retryable`, `source`). Best-effort and not retried; add it by hand with `PUT /incidents/<id>/tags`.
- **Escalate:** api down or DB 503 after one restart.

### 2. Alerts ignored (`alert.ignored`)
- **Symptom:** alert fires, no incident. Webhook returns 200 with `"ignored": n`.
- **Confirm:** `docker compose logs ingest | grep alert.ignored` and read `reason`.
- **Do:** `no_service`: the log line carries the alert's `service` and `tidepool_service_id` label values (`null` if absent); compare them with the names from `GET /services`. An `alert.service_id_invalid` warning for the same fingerprint means `tidepool_service_id` was set but is not a positive whole number (`value` shows it). Then add label `tidepool_service_id` (positive int) or `service` (matches a service name, case-insensitive) to the alert, or set `INGEST_DEFAULT_SERVICE_ID` and restart ingest. `no_fingerprint`: the alert has no fingerprint and no labels, so add labels. A missing or empty fingerprint is not itself an error: ingest derives `derived:<sha256>` from source plus labels plus `generatorURL` and logs an `alert.fingerprint_derived` warning, so the resolve maps to the same incident. A repeated firing for an open fingerprint is ignored on purpose (`processed=0`). `service_archived`: the service is archived and refuses new incidents. `GET /services` hides archived services; the log line carries `service_id` to identify it. Reopen the service (`tidepool services unarchive <id>`) or suppress the alert at the source until the service is ready again. Spot archived-service refusals with `grep '"reason": *"service_archived"'`.
- **Escalate:** the alert owner, if labels are wrong at the source, or the service owner if the service was archived unintentionally.

### 3. Probe cannot report; buffer grows
- **Symptom:** `report failed retry=true buffered=N` repeating, then `buffer overflow dropped=N`.
- **Confirm:** `docker compose logs probe | grep -E 'report (failed|rejected)|buffer overflow'`; check the api (`/healthz`).
- **Do:** fix the api. The `report ok`, `report failed` and `report rejected` lines carry `duration`, the time the batch POST took; a rising `duration` means the api is slowing before reports time out. The probe buffers in memory up to 1000 results, drops the oldest beyond that, retries each tick, and loses the buffer on restart (so do not restart it needlessly). `report failed retry=true status=429` means the api rate limit (100 req/min per IP) was hit: the batch is kept and retried next tick. Other `report rejected dropped=N status=4xx` is not retried: 404 means the `service_id` does not exist (`curl -s localhost:3000/services`), 400 a bad payload. Fix `service_id` in the probe config.
- **Escalate:** api owner if the api is down.

### 4. A probed endpoint is down or timing out, or the probe won't start
- **Symptom:** `probe cycle ... down=N`; `GET /probes` shows `ok:false` with an `error`, ending `(after 3 attempts)` once retries are used up (`-retries`, default 2, or the probe's own `retries`). `recovered=N` counts probes that passed on a retry. `tls: certificate expires in <n> days` means the probe's `min_cert_days` threshold was crossed (`<n>` rounds down, so `0 days` = under a day left): renew the certificate; the probe recovers on the next check. Or the probe container restarts.
- **Confirm:** `curl -s localhost:3000/probes`; `docker compose logs probe`. A config error prints `probe: invalid config:` plus one `- ...` line per problem, and exits 2. Since #142 `timeout_seconds` must be <= `interval_seconds`, e.g. `timeout_seconds (60) must be <= interval_seconds (30)`.
- **Do:** check a change before deploying with `probe -validate -config <file>` (exit 0 = valid, 2 = problems on stderr; it does not probe). Fix `deploy/compose/probe.json` (compose) or the config mounted at `/etc/probe/config.json`, then `docker compose up -d probe`. If the target really is down, escalate to its owner.

### 5. Incident stuck, or 409 on ack/resolve
- **Symptom:** resolve returns 409.
- **Do:** resolving a non-SEV4 incident requires acknowledge first (`tidepool incidents ack <id>`, then `resolve`). Both transitions also return 409 when already done (`incident already acknowledged` / `incident already resolved`): that is not an error. Ingest handles both itself.
- **Also, webhook deliveries failing:** `GET /webhooks/:id/deliveries` (add `?status=failed`, and `?since=…&until=…` to bound an outage window) shows attempts and errors (a 200 logs `webhook.deliveries_list … ms=<n>`, the time in whole milliseconds to answer, so grep the api stdout for slow reads; every response, errors included, carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin` and `Cache-Control: no-store`, so `curl -I` shows them). After `WEBHOOK_MAX_ATTEMPTS` (6) a delivery is `failed`; `POST /webhooks/:id/deliveries/:deliveryId/redeliver` retries it (409 if the subscription is paused, resume it first). `POST /webhooks/:id/ping` sends a test. Private/internal target URLs are rejected by the SSRF guard unless `TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS=1`. Secrets are encrypted with `TIDEPOOL_SECRET_KEY`; if the api logs `webhook.secret_key_missing` it will not start, and `webhook.secret_decrypt_failed` means the key does not match the stored data (see "Rotating `TIDEPOOL_SECRET_KEY`").

### 6. One alert opens many incidents / its resolve closes nothing
- **Symptom:** one Grafana alert opens a new incident on every notification, and the resolve closes none of them.
- **Confirm:** `docker compose logs ingest | grep -E 'incident.opened|alert.fingerprint_derived|alert.ignored'`. Repeated `incident.opened` for one alertname, each after an `alert.fingerprint_derived` with a different fingerprint, then `alert.ignored reason=unknown_fingerprint` on the resolve.
- **Do:** something per-notification (a templated value or timestamp) is in the derived identity. Ingest hashes source, labels and `generatorURL`, not annotations; check that the payload's `labels` and `generatorURL` are the same on every notification of the rule. Close the extra incidents by hand.
- **After a deploy of this fix:** an alert that is firing across the deploy gets a new key, so expect one more incident for it. Close the old one by hand.

### 7. Budget alert firing (`budget_alert_opened`, `budget.alert` webhook)
- **Symptom:** a `budget.alert` webhook, or a `budget_alert_opened` line in the api log (`service_id`, `burn_rate_1h`, `threshold`, `maintenance_excluded_ms`). An alert opens when the service's 1h burn rate reaches `SLO_BURN_THRESHOLD` (default 14.4: 2% of the 30-day budget in an hour). At most one alert is open per service.
- **Confirm:** `curl -s localhost:3000/services/<id>/alerts` (newest first; the open alert has `resolved_at: null`; `?limit=1` gives the newest, and `since=` shows flapping, one alert per threshold crossing; encode `+` as `%2B`). `curl -s localhost:3000/services/<id>/slo` shows `burn_rate_1h`, `burn_rate_6h`, the remaining error budget and `alert` (`null` means it has already resolved). CLI: `tidepool slo <service> --alerts`. Log: `docker compose logs api | grep budget_alert_`.
- **Check maintenance windows:** `curl -s 'localhost:3000/services/<id>/maintenance?state=active'`. Active and completed windows (canceled ones only up to `canceled_at`) are already subtracted from downtime, and `maintenance_excluded_ms` shows how much. If the alert fired during planned work, the window was missing, scheduled too late or canceled: schedule or correct it (`POST /services/<id>/maintenance`, `PATCH /maintenance/<id>`). Burn drops on the next evaluation. Do not edit the database.
- **Check open incidents:** `curl -s 'localhost:3000/incidents?service_id=<id>&status=triggered&severity=SEV1&severity=SEV2'`, then the same with `status=acknowledged`. Only SEV1 and SEV2 incidents count towards burn, and an unresolved one counts up to now. If one is open, work that incident: the alert is a symptom of it. If none is open, look for one resolved within the last hour, or a wrongly set severity.
- **How it resolves:** automatically; there is no manual close or ack. The alert resolves when the 1h burn rate drops below the threshold: the downtime rolls out of the 1h lookback, or maintenance is excluded. Resolving the incident therefore does not close the alert at once, as up to an hour of downtime can stay in the window. The worker evaluates every `BUDGET_ALERT_TICK_MS` (default 30000) and each `/slo` read evaluates too. Expect `budget_alert_resolved` and `resolved_at` set. Resolving emits no webhook, only the log line and the alerts list. If it stays open with burn below the threshold, check the worker: `BUDGET_ALERT_TICK_MS=0` disables it, a second api instance is unsupported, and `budget_alert_worker_error` means it is failing. A `GET /services/<id>/slo` read forces an evaluation.
- **No metric:** there is no metric or alert rule for budget alerts on `/metrics`; the log lines, the webhook and the alerts list are the only signals.
- **Escalate:** the service's `owner_team` if the burn comes from a real outage; the api owner if the worker is not evaluating.

### 8. tidepool CLI hangs or fails
- **Symptom:** a `tidepool` command exits 1 after a wait, or fails at once, with an `error:` line and a `hint:` line on stderr:
  - request timeout: `error: request to <url> timed out after 30s (raise it with --timeout or TIDEPOOL_TIMEOUT)`, then `hint: the API is slow or down; retry, or raise --timeout (now 30s); see RUNBOOK "tidepool CLI hangs or fails"`
  - overall deadline: `error: command exceeded the overall deadline of 60s (raise it with --deadline or TIDEPOOL_DEADLINE)`, then `hint: the command took too long overall; raise --deadline (now 60s) or set TIDEPOOL_DEADLINE, 0 disables it; see RUNBOOK "tidepool CLI hangs or fails"`
  - API unreachable: `error: cannot reach <url>: <cause>`, then `hint: check TIDEPOOL_URL / --url, and that the API answers: curl <url>/healthz`
  - rate limited (429): `hint: rate limited (100 req/min per IP); wait the Retry-After time and retry`
  - API failure (5xx): `hint: the API failed; check its health with curl <url>/healthz and retry; see RUNBOOK`
- **Confirm:** `curl -s localhost:3000/healthz` (healthy: `{"status":"ok","db":"ok",...}`; 503 means SQLite is unusable). The CLI talks to `--url` / `TIDEPOOL_URL`; check the `<url>` in the error is the API you mean.
- **Do:**
  - `--timeout` / `TIDEPOOL_TIMEOUT` limits each request (default 30s). `--deadline` / `TIDEPOOL_DEADLINE` limits the whole command, including 429 waits (default 60s, shown as `60s`). Both take `500ms`, `30s`, `2m` or a bare number of seconds; `0` disables the limit. The flag beats the env var, an empty env var counts as unset, and an invalid value exits 2.
  - A paged or multi-request command (`incidents list`, `import`) can pass the deadline even when no single request is slow: raise `--deadline`, not `--timeout`.
  - 429: the api rate limit (100 req/min per IP, `Retry-After` header) was hit. `incidents list` and the note requests of `import` wait `Retry-After` (1 to 60 seconds, 1 if absent) and retry up to 3 more times; the waits count against the deadline. Other commands, and the create step of `import` (re-running is safe if nothing was created), show the hint at once. Wait it out and find the noisy client (see mode 1).
  - Timeout, 5xx or unreachable with a failing `/healthz`: fix the api (modes 1 and 3, and the table in section 1), then retry.
- **Escalate:** the api still fails `/healthz` after one restart (as in mode 1), or the command still fails against a healthy `/healthz` after raising `--timeout` / `--deadline`.

## 3. Logs

| Service | Format | Compose |
| --- | --- | --- |
| ingest | one JSON object per line on stdout (alert status is matched case-insensitively): `startup`, `webhook.received` (`source`, `alerts`, `firing`, `resolved`, and for Alertmanager only `receiver`: cut to 200 characters, `null` if absent or not a string; `firing + resolved` < `alerts` means some alerts were `acknowledged` or had another status and were ignored as `bad_status`, or the line is an unsupported PagerDuty event, which logs `alerts=1` with both counts 0), `incident.opened`, `incident.acknowledged`, `incident.resolved`, `alert.ignored`, `webhook.rejected` (warning; `source`, `reason`: `secret_unset`, `missing_signature`, `bad_signature`, `invalid_json`, `bad_shape`, `body_too_large` or `invalid_content_length`; also counted on ingest `/metrics` as `ingest_webhooks_rejected_total{source,reason}`, see `sum by (source,reason)(increase(ingest_webhooks_rejected_total[15m]))`; no alert rule exists in this repo, a useful one is `increase(ingest_webhooks_rejected_total{reason=~"bad_signature|missing_signature|secret_unset"}[15m]) > 0`), `api.error`, `http.request` (`method`, `path`, `status`, `duration_ms`, `user_agent`: caller's User-Agent cut to 200 characters, `null` if absent), `shutdown` (also `alert.fingerprint_derived`, `incident.note_failed`, `incident.tag_failed`, `startup.failed`) | `docker compose logs -f --tail=200 ingest` |
| probe | slog text on stderr: `probe started`, `probe cycle`, `probe.down`, `probe.up`, `probe.slow`, `report ok`, `report failed`, `report rejected`, `buffer overflow`, `probe stopped` | `docker compose logs -f --tail=200 probe` |
| api | console output; JSON events `webhook_delivery`, `webhook_delivery_failed`, `webhook_worker_error`, `budget_alert_*`, `maintenance_*`, `validation.unsupported_media_type` (a non-JSON `Content-Type` was rejected with 415, e.g. on `POST /services/:id/maintenance`, `POST /incidents`, `POST /services` or `PATCH /services/:id`; logs method, path and content type, never the body), `retention_pruned`, `retention_days_invalid`, `retention_worker_error`, `webhook.secrets_migrated`, `secrets.reencrypted`, `secrets.reencrypt_failed`, `webhook.secret_key_missing`, `webhook.secret_key_invalid`; plain lines like `probe results rejected` | `docker compose logs -f --tail=200 api` |
| web | nginx | `docker compose logs -f --tail=200 web` |

`GET /action-items` logs `action_items.listed count=<n> total=<n> overdue=<v|-> status=<v|-> service_id=<v|-> q=<JSON text|"-"> since=<UTC ISO|->` in the api output. A repeated `q` logs `action_items.list_rejected reason=repeated_param param="q"`; a blank `q` is a validator 400 naming `q` and is not logged by this line. A `since` other than `-` is the normalised UTC time the caller sent; a bad `since` is a 400 naming `since` and is not logged by this line. Responses from `GET /action-items`, 200 and 400 alike, carry `Cache-Control: no-store`; check with `curl -si <api>/action-items | grep -i cache-control`. They also carry `X-Content-Type-Options: nosniff`; check with `curl -si <api>/action-items | grep -i x-content-type-options`. `GET /action-items/summary` sends it too, on 200 and on validator 400 (`curl -si <api>/action-items/summary | grep -i x-content-type-options`). No log line or metric covers either header. `GET /action-items` also sends `Vary: Accept-Encoding` on 200, 304 and 400; check with `curl -si <api>/action-items | grep -i vary` and the same on a conditional GET. No log line or metric covers it. A 200 also carries a weak `ETag`; a matching `If-None-Match` gets a 304 with no body, logged as `action_items.not_modified count=<n> total=<n>`. Check with `curl -si -H 'If-None-Match: <etag>' <api>/action-items`. There is no 304-rate metric; search the log for `action_items.not_modified` to see adoption. `GET /postmortems/:id/action-items` also sends `Vary: Accept-Encoding` on 200, 304, 400 and 404; check with `curl -si <api>/postmortems/<id>/action-items | grep -i vary` and the same on a conditional GET. No log line or metric covers it.
- `PATCH /postmortems/:id` logs `postmortem.edited postmortem_id=<id> fields=<field,names|->` on 200 when the update succeeds, with field names separated by commas in the order summary, impact, root_cause, timeline. `fields=-` when no fields actually changed. Check: `docker logs <api> | grep postmortem.edited`. There is no metric or alert for it.

ECS (`deploy/terraform/logs.tf`): CloudWatch log groups `/ecs/<name>/api`, `/ecs/<name>/web`, `/ecs/<name>/ingest`, `/ecs/<name>/probe`, kept `log_retention_days`. Tail with `aws logs tail /ecs/<name>/ingest --follow` (unverified: not run, not in the repo).

## 4. Restart and rollback

Compose:
- Restart: `docker compose restart <api|web|ingest|probe>`.
- Rebuild and redeploy: `docker compose up -d --build --wait <service>`. Probe has no healthcheck, so `--wait` only means "running".
- Data lives in the `api-data` and `ingest-data` volumes. **Never run `docker compose down -v`**: it deletes both SQLite files (incidents, and the ingest fingerprint map).
- Rollback: `git checkout <previous-tag-or-sha>`, then the rebuild command above. No automated rollback exists in the repo.
- Restarting ingest or the api is safe for senders: they retry on 502. Restarting the probe loses its unsent buffer.

ECS (`deploy/terraform/README.md`):
- Force a restart: `aws ecs update-service --cluster <c> --service <s> --force-new-deployment` (unverified: not run).
- Rollback: set the previous `image_api|web|ingest|probe` URI in the module inputs and apply from a person's terminal. Never run `terraform apply` from CI.
- api and ingest run `desired_count = 1` with min healthy 0, so every deploy is a short outage. **Never raise the count**: SQLite is single-writer.
- Probe config on ECS arrives as `PROBE_CONFIG_JSON`, which the probe reads directly (no file needed). Precedence: explicit `-config` flag (`-config -` reads stdin, error prefix `stdin:`), then non-blank `PROBE_CONFIG_JSON`, then the `PROBE_CONFIG` file. If the probe won't start, check the startup log's `config_source` and any error prefixed `PROBE_CONFIG_JSON:` (invalid JSON does not fall back to the file).

## resolved_by column

On startup the api adds the nullable `incidents.resolved_by` column if missing. There is no backfill: before this release the API wrote no `status_change` timeline entries, so nothing records who resolved an old incident. Incidents resolved before this release keep `resolved_by` NULL. The column is set only at resolve time, from `X-Tidepool-User`, else the responder, else NULL. Acknowledge and resolve also write a `status_change` timeline entry with the same author. The `migration resolved_by_backfill filled=N` log line no longer exists.

Rollback:
- The previous image ignores the column, so rolling back the image breaks nothing.
- To clear the values: `UPDATE incidents SET resolved_by = NULL;`
- To remove the column (SQLite 3.35 or later; check the version better-sqlite3 bundles): `ALTER TABLE incidents DROP COLUMN resolved_by;`
- Take the same file-copy backup as for the name migration first (the db plus `-wal` and `-shm`).

## acknowledged_by column

On startup the api adds the nullable `incidents.acknowledged_by` column if missing. There is no backfill: incidents acknowledged before this release keep `acknowledged_by` NULL. The column is set at acknowledge time, from `X-Tidepool-User` (blank counts as absent; longer than 100 characters after trimming is a 400 `validation.rejected` on acknowledge, resolve and reopen), else the responder, else NULL, and cleared on reopen. Acknowledging logs `incident.acknowledged incident=<id> by=<actor|none>`.

Rollback:
- The previous image ignores the column, so rolling back the image breaks nothing.
- To clear the values: `UPDATE incidents SET acknowledged_by = NULL;`
- To remove the column (SQLite 3.35 or later): `ALTER TABLE incidents DROP COLUMN acknowledged_by;`

## Incident transition logging

Resolving an incident logs `incident.resolved incident=<id> by=<actor|none>`, where `<actor|none>` follows the same pattern as acknowledge and reopen: the value from `X-Tidepool-User` header (blank counts as absent), else the incident's responder, else `none`. Resolving a non-SEV4 incident requires acknowledge first (409 otherwise). Acknowledge logs `incident.acknowledged incident=<id> by=<actor|none>` and reopen logs `incident.reopened incident=<id> by=<actor|none>`. On-call can grep `incident.resolved` and cross-check with `webhook.event recorded type=incident.resolved` to verify that every resolve was recorded.

Patching an incident (PATCH /incidents/:id) logs `incident.updated incident=<id> fields=<field,names>` on 200 when fields change (title, severity, responder); no log appears for no-op requests (identical values) or errors (400, 404). The fields list never contains values, only field names—so responder edits (including deprecated assignee alias changes) are reported as `fields=responder`, never containing the actual responder name or title text.

The ingest service emits a separate JSON log event named `incident.resolved` (see `ingest/src/ingest/handler.py:191`) with a `source` field (`alertmanager`, `grafana` or `pagerduty`, the webhook that sent the resolve); on-call should grep by container or add `by=` to filter the api's plain-text resolve line.

## Rotating `TIDEPOOL_SECRET_KEY`

The key encrypts webhook secrets and Slack channel URLs. On every start the api re-encrypts any such value that is plaintext or only readable with `TIDEPOOL_SECRET_KEY_PREVIOUS`, and logs `{"event":"secrets.reencrypted","rewritten":N,"failed":M}`.

1. Generate a new key: `openssl rand -base64 32`.
2. Take a file-copy backup of the db (plus `-wal` and `-shm`).
3. Set `TIDEPOOL_SECRET_KEY` to the new key and `TIDEPOOL_SECRET_KEY_PREVIOUS` to the old key, then restart the api.
4. Check `docker compose logs api | grep secrets.reencrypt`: `failed` must be 0 and there must be no `secrets.reencrypt_failed` line. `rewritten` is the number of rows moved.
5. Restart once more and confirm `rewritten:0`.
6. Only then remove `TIDEPOOL_SECRET_KEY_PREVIOUS`. Dropping it earlier loses every row that was not rewritten; a row with `failed` stays unreadable under the new key.

Startup does not block on unreadable rows; they fail per delivery (`webhook.secret_decrypt_failed`). The api will not start with the previous key set but no current key (`webhook.secret_key_missing`) or a malformed previous key (`webhook.secret_key_invalid`).

Rollback: swap the keys back (old as `TIDEPOOL_SECRET_KEY`, new as `TIDEPOOL_SECRET_KEY_PREVIOUS`) and restart; rows are re-encrypted under the old key. Or restore the file copy.

## Service name uniqueness migration

On startup the api renames duplicate service names (ignoring case and surrounding spaces) and creates the unique index `idx_services_name_unique`. The lowest id keeps its name; the others become `<trimmed name> (<n>)`, n from 2. Nothing is deleted or merged and ids never change. Each rename is a row in `service_name_migrations` and a log line `migration service_name_dedup renamed id=… old=… new=…`, plus a summary line with the count. Re-running is a no-op.

**Before deploying**, stop the api and copy the SQLite file together with its `-wal` and `-shm` files, if they exist. `DB_PATH` is the api's database path: `/data/tidepool.sqlite` on ECS (`deploy/terraform/ecs.tf`), and the file on the `api-data` volume under compose. The default is `tidepool.sqlite`.

On ECS, EFS automatic backups exist when `efs_enable_backup` is true, but they do not replace this pre-migration copy. Restore is through AWS Backup and has not been verified.

```bash
DB_PATH=/data/tidepool.sqlite   # use the value your api runs with
for f in "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"; do [ -e "$f" ] && cp "$f" "$f.pre-name-unique"; done
ls -l "$DB_PATH.pre-name-unique"   # confirm the backup exists
```

Rollback:
- Rolling back to the previous image does **not** undo the data: renamed services, `service_name_migrations` and the index stay. The old image starts fine and ignores them.
- The old image has no 409 handling: a POST or PATCH that would duplicate a name hits the index and returns **500**. No duplicate is written.
- Ids are unchanged, so incidents, rotations, probes and budget alerts keep working. Ingest on the old image resolves to the surviving row, the same one as before.
- To revert the names (this re-allows duplicates and ingest matching the wrong service), drop the index **first**: restoring `checkout ` next to the surviving `Checkout` would otherwise violate the unique index and fail the whole UPDATE. The old image's startup does not recreate the index.
  ```sql
  DROP INDEX idx_services_name_unique;
  UPDATE services SET name = (
    SELECT m.old_name FROM service_name_migrations m
    WHERE m.service_id = services.id ORDER BY m.id ASC LIMIT 1)
  WHERE id IN (SELECT service_id FROM service_name_migrations);
  DELETE FROM service_name_migrations;
  ```
  The final `DELETE` is optional, but without it the history is recorded twice if you redeploy the new image (it will dedupe again).
- Restoring the pre-deploy file copy is the only way to an exact pre-migration DB, and it loses writes made since.
- Redeploying the new image after a rollback is safe: the migration is idempotent.

## Archived services: webhooks and on-call

Archiving is enforced in five places only: `GET /services` and `GET /public/status` hide archived services, `POST /incidents` and `POST /services/:id/maintenance` for one return 409, and the web and CLI expose archive and unarchive. No other code reads `archived_at`, so for an archived service:

- **Webhooks:** events for its existing incidents are still emitted. Subscriptions scoped to it are not paused or removed, and a new subscription for it is still accepted. To stop traffic, pause the subscription: `tidepool webhooks pause <id>`.
- **Escalation and paging:** escalation still runs for its open `triggered` incidents, so pages and Slack notices continue until they are acked or resolved. To stop them, ack or resolve those incidents.
- **Rotation:** the service's rotation is kept and can still be read and edited (`/services/:id/rotation`). Team on-call (`/oncall`) is per team and unaffected.
- **Public status:** it is omitted from `GET /public/status` (the `public.status` log line reports `archived_hidden`; a conditional request answered with 304 logs `public.status_not_modified` instead). Its public incidents still show in `/public/incidents`.
- **New incidents:** refused with 409, so once the open incidents are closed there are no new webhooks, escalations or pages. Spot refusals in the API log: `incident.create refused service=<id> reason=archived`. New maintenance windows are refused the same way (`maintenance.create refused service=<id> reason=archived`); existing windows can still be edited and canceled. Archive and unarchive log `service.archived id=…` and `service.unarchived id=…`; service create, edit and delete log `service.created id=…`, `service.updated id=… fields=<names>` and `service.deleted id=…`.

## Incident retention

The api prunes resolved incidents older than `TIDEPOOL_RETENTION_DAYS` (default 365; see README "Incident retention" for what is kept). **The first tick runs at api startup**, so the first boot of an image with retention prunes at once (up to 100 incidents per tick, oldest first, then every `RETENTION_TICK_MS`, default 3600000). Decide before you deploy; stopping it afterwards does not bring back what has gone.

Before an upgrade:
1. Take a file-copy backup of the db (plus `-wal` and `-shm`). This is the only way back.
2. To lengthen: set `TIDEPOOL_RETENTION_DAYS` to a larger positive integer. To turn off: set `RETENTION_TICK_MS=0`. No `TIDEPOOL_RETENTION_DAYS` value disables it: 0, negative, non-integer or blank means 365 and logs `{"event":"retention_days_invalid","value":..,"using":365}`.
3. Compose: add the variable under the api `environment:` in `docker-compose.yml`. ECS: set `api_retention_days` in the module call (default 365; passed as `TIDEPOOL_RETENTION_DAYS`; must be a positive integer, checked at plan time).
4. Deploy, and check `docker compose logs api | grep retention`: the startup line is `retention worker started (retention N days, interval Mms)` or `retention worker disabled`.

Reading the logs (`docker compose logs api | grep retention_`):
- `{"event":"retention_pruned","pruned":N,"cutoff":"<ISO>"}` appears only when N>0. No line means nothing was eligible; check the startup line to know the worker is running. `pruned` is per tick and capped at 100, so a backlog shows consecutive lines an interval apart.
- `{"event":"retention_worker_error","message":..}`: the tick failed (its transaction is rolled back); the next tick retries.
- `SELECT count(*) FROM incident_archive` counts what has been pruned.

Deletes are not reversible. Only the `incident_archive` row (id, service, title, severity, created and resolved times) survives; the timeline, updates, escalations, tags and postmortem are gone. Recovering them needs the file-copy backup from step 1. There is no restore tool. To undo a mistaken lengthening or shortening, change the variable and restart; it only affects future ticks.

## Shell in a task (ECS Exec)

Requires `enable_execute_command = true` (see `deploy/terraform/README.md`). Unverified, not run here:

```
aws ecs execute-command --cluster <name> --task <id> --container api --interactive --command /bin/sh
```

api (`node:22-slim`) and ingest (`python:3.11-slim`) have shells; probe is distroless and has none. No `sqlite3` CLI is known to ship, so use `node` on api or `python3 -c 'import sqlite3...'` on ingest.

## 5. Known gaps

- No API authentication; the web proxy exposes `/api/*` through the ALB. Keep it on a private network.
- Ingest and the api workers (webhooks, escalation, budget, maintenance) are single-instance. The api rate limit counters are in memory.
- If ingest crashes after the api created an incident but before its local row is written, the redelivery opens a duplicate incident.
- No operational metrics or alerts: the api `/metrics` route is incident statistics plus `uptime_seconds` (a low value after a deploy confirms the restart); it has no other process metrics and nothing scrapes it. Nothing alerts on `api.error`, `buffer overflow` or a silent probe. Terraform adds no alarms (suggested: ALB `UnHealthyHostCount`, ECS `RunningTaskCount`).
- `GET /reports/volume` logs `reports/volume … total=<n> ms=<whole ms>` (`grep reports/volume`); there is no metric or alert for it.
- Probe buffer is lost on restart. Alertmanager and Grafana fingerprints share one table.
- Nothing alerts on retention: no alarm on `retention_pruned` or `retention_worker_error`, and no metric. The archive is never pruned.
