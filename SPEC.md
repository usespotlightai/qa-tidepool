# Tidepool spec

## Domain
- **Service**: something that can break (`id`, `name`, `owner_team`, `priority` 1–5, default 3).
- **Incident**: `id`, `service_id`, `title`, `severity` (SEV1–SEV4), `status` (`triggered` → `acknowledged` → `resolved`), `created_at`, `acknowledged_at`, `resolved_at`, `assignee`, `owner_name`, `owner_email` (owner is a person; both set or both null; separate from `assignee`).
  - `PATCH /incidents/:id/owner`: body `{name, email}` sets the owner, `null` clears it; 200 with the incident, 400 on a bad body, 404 on an unknown id. Adds no timeline entry.
- **Timeline entry**: append-only notes and status changes on an incident.
- **Postmortem**: `id`, `incident_id` (unique), `summary`, `impact`, `root_cause`, `timeline` (array of `{at, kind: note|status_change|escalation, text}`), `state` (`draft`, `in_review`, `published`), `created_at`, `updated_at`, `published_at`. Only a resolved SEV1/SEV2 incident can have one (409 otherwise, and 409 if one exists). Created in `draft` with empty text fields; the server drafts the timeline from the incident's notes, status changes and escalations, plus creation and resolution when no status change already covers them. Editable via `PATCH` while `draft` or `in_review`. State moves: `draft -> in_review` (`POST /postmortems/:id/submit`), `in_review -> draft` (`/return`), `in_review -> published` (`/publish`, sets `published_at`); nothing else is legal (409), and `published` is terminal. Submit and publish require non-empty (after trim) `summary`, `impact` and `root_cause` (400 listing the missing ones). A published postmortem is read-only: `PATCH` returns 409 (checked before the body is validated). Action items stay editable after publish.
- **Action item**: `id`, `postmortem_id` (cascade delete), `title` (non-empty, max 200), `owner_email` (valid email, trimmed, case preserved; compare case-insensitively), `due_date` (`YYYY-MM-DD`), `status` (`open`, `done`), `created_at`, `updated_at`, `completed_at` (set when status becomes `done`, cleared on reopen). Allowed on a postmortem in any state, including `published`. `GET /postmortems/:id` includes `action_items`. `GET /action-items` lists items across all postmortems and services (filters `overdue`, `status`, `owner`, `service_id`; ordered by `due_date`, then `id`), adding `incident_id`, `service_id`, `service_name` and `overdue`. An item is overdue when `status` is `open` and `due_date` is strictly before today in UTC (by the injected clock); done items are never overdue.
- **On-call schedule**: weekly rotation of people per team; "who is on call now" is derived.
- **Maintenance window** (per service): `id`, `service_id`, `title` (non-empty after trim, max 200), `description` (string, default `""`, max 2000), `starts_at`, `ends_at` (ISO-8601 UTC, `ends_at` strictly after `starts_at`, max length 30 days), `canceled_at` (null or timestamp), `created_at`, `updated_at`. Derived `state`: `canceled` if `canceled_at` is set, else `scheduled` (now < start), `active` (start <= now < end), `completed` (now >= end). Times are half-open `[starts_at, ends_at)`. Time comes from the injected clock, never `Date.now()`. A window may not overlap another non-canceled window on the same service (409). A `starts_at` more than 60 s before now is 400 on create and on PATCH of a scheduled window; a start within the last 60 s is accepted (stored as given) and the window is `active` immediately. Only `scheduled` windows can be edited freely; an `active` window may only change `title`, `description` and `ends_at`; `completed` and `canceled` windows are read-only (409). `POST /maintenance/:id/cancel` is 409 if the window is already canceled or completed; canceling an active window ends it now for all purposes below.
  - `POST /services/:id/maintenance`, `GET /services/:id/maintenance` (filter `state`), `GET /maintenance` (all services; filters `state`, `service_id`), `GET /maintenance/:id`, `PATCH /maintenance/:id`, `POST /maintenance/:id/cancel`. 404s name the resource and id (see `api/test/not-found-messages.test.ts`).
- **Severity cap**: `POST /incidents` takes an optional `force_severity: boolean` (default false). If the incident's service has an active maintenance window at creation time, `severity` is SEV1 or SEV2 and `force_severity` is not true, the incident is created as SEV3, the response adds `severity_capped_from: "SEV1"|"SEV2"` (otherwise the field is absent or null) and a timeline note says so. `PATCH /incidents/:id` is not capped.
- **Public incident update**: table/entity `incident_updates`: `id`, `incident_id`, `status` (`investigating|identified|monitoring|resolved`), `message` (trimmed, 1-280 chars), `created_at`. Append-only and separate from the internal timeline (no timeline entry is created and none is read). `POST /incidents/:id/public-updates` (body `{status, message}`, 201), `GET /incidents/:id/public-updates` (oldest first). Resolving an incident does NOT add a public update automatically. An incident is **public** once it has at least one public update.
- **Public status**: all `GET`, no auth, under `/public`; still subject to the existing rate limit (README "Rate limiting") unless the limiter's config says otherwise. Never expose `owner_team`, `priority`, `slo_target`, severity, assignee, owner, escalations, timeline, postmortems, budget or alerts.
  - `GET /public/status`: `{ generated_at, services: [{ id, name, status, active_maintenance: {title, description, starts_at, ends_at} | null, next_maintenance: {...} | null }] }`, ordered by service id. `status` is derived: `maintenance` if the service has an active window; else `outage` if it has an open SEV1 (an active window wins over an open SEV1, even one that began earlier: the window is the operator's deliberate statement of planned work, it matches the SLO rule that subtracts maintenance from SEV1/SEV2 downtime, and the incident stays public via its updates; canceling the window restores `outage`); else `degraded` if it has an open SEV2 or SEV3; else `operational`. SEV4 never changes status.
  - `GET /public/uptime`: `{ days: 90, services: [{ id, name, days: [{date: "YYYY-MM-DD", uptime_percent}] }] }`: the last 90 UTC days ending today (oldest first, today partial up to now); per-day uptime = 100 * (1 - downtime / day length elapsed), using the SLO downtime rule (SEV1/SEV2 minus maintenance), rounded to 3 decimals, 100 for days with no downtime.
  - `GET /public/incidents`: public incidents that are unresolved or were resolved in the last 90 days, newest first: `{ id, service_id, service_name, title, status (the latest public update's status), started_at (incident created_at), updates: [{status, message, created_at}] oldest first }`. `?service_id=` filter.

## Milestones
1. API: CRUD for services and incidents, status transitions with validation (no resolve before acknowledge, except SEV4), timeline, SQLite persistence, tests.
2. On-call: rotations, `GET /oncall/:team` (who is on call now), auto-assign new incidents to the current on-call person.
3. Web: incident list with filters, incident detail with timeline, acknowledge/resolve buttons, service list.
4. Metrics: MTTA / MTTR per service over a time window, `GET /metrics`.
5. CI: lint, typecheck, tests on every PR (GitHub Actions).
6. CLI: `tidepool` command to list, show, acknowledge, resolve and note incidents and see who is on call.
7. Reliability: SLO reports, `GET /services/:id/slo` and `GET /slo`. Window is 30 days; downtime = time SEV1/SEV2 incidents were open (created to resolved, or to now if unresolved), overlaps counted once; burn rate = (downtime in lookback / lookback) / (1 - target), for lookbacks of 1h and 6h back from now; `remaining_seconds` may be negative. Budget alerts: a service whose 1h burn rate is >= `SLO_BURN_THRESHOLD` (default 14.4) gets one open alert (table `budget_alerts`, at most one open per service); it resolves when the rate drops below. Evaluated by a worker (`BUDGET_ALERT_TICK_MS`) and on every SLO read. SLO responses carry `alert` (`{id, triggered_at, burn_rate_1h, threshold}` or null); `GET /services/:id/alerts` lists alerts newest first.
8. Maintenance windows and public status: maintenance windows, severity cap, public incident updates and the `/public` endpoints (see Domain). SLO change: downtime = merged SEV1/SEV2 intervals minus the merged maintenance intervals of the same service, for the 30-day window and for the 1h/6h burn lookbacks. Maintenance counts when the window is active or completed (non-canceled), and a window canceled while active excludes only up to `canceled_at`; a canceled window that never started excludes nothing. Availability and the budget still use the full 30-day window length as denominator. Web: `/status` renders outside the internal Layout (no internal nav; its own header); `/services/:id` gets a Maintenance section (list, schedule, cancel). CLI: `tidepool maintenance list|create|cancel`, `tidepool status [--json]`.
9. Outbound webhooks: subscriptions with signed, retried deliveries of incident, budget and maintenance events, and a delivery log (see "Webhook subscription / event / delivery"). The subscription CRUD comes first; events, delivery, the worker and the delivery-log routes follow.

## Reports
- `GET /reports/response-times` (`from`, `to` default last 30 days, `team`, `service_id`): MTTA/MTTR per service and per team (pooled samples), median and nearest-rank p90 in seconds, over incidents created in `[from, to]`, with each service's own maintenance time subtracted from every sample.
- `GET /reports/volume`: `{from, to, weeks: [{week_start, total, by_severity: {SEV1..SEV4}}]}`. Query `from`/`to` (ISO-8601 with offset; default `to` = now from the injected clock, `from` = `to` - 30 days; 400 if `from` > `to` or invalid), optional `team` (exact `owner_team`) and `service_id`. Counts incidents with `created_at` in [from, to] inclusive, by UTC Monday-start week (`week_start` = Monday `YYYY-MM-DD`), one entry per overlapping week, zero-filled, oldest first. Unknown `team`/`service_id` gives 200 with zeros.

## Rules
- TypeScript strict mode everywhere. No `any`.
- Every endpoint has tests.
- Keep PRs small and focused.

## Webhook subscription / event / delivery

Follow the repo rules in SPEC.md: strict TypeScript, no `any`, every endpoint has tests, time from the injected clock (never `Date.now()` in domain code), HTTP via an injectable `fetch` so tests never touch the network. Keep the PR small; touch only what your task names.

## Subscription (table `webhook_subscriptions`)
`id`, `url` (http or https, max 2000), `secret`, `event_types` (non-empty subset of: incident.created, incident.acknowledged, incident.resolved, incident.escalated, budget.alert, maintenance.started), `service_id` (null = all services; FK to services, ON DELETE CASCADE), `paused` (boolean, default false), `description` (string, default "", max 200), `created_at`, `updated_at`.
- The secret is stored in plaintext (needed to sign). On create, if the body has no `secret` the server generates 32 random bytes as hex. The secret is returned ONLY in the create response; every other response carries `secret_set: true` and never the secret. `secret` min length 16 when supplied. PATCH can rotate it (response then also includes it once).
- API: `POST /webhooks` (201), `GET /webhooks` (filters `service_id`, `paused`; ordered by id), `GET /webhooks/:id`, `PATCH /webhooks/:id` (url, description, event_types, service_id, paused, secret), `DELETE /webhooks/:id` (204), `POST /webhooks/:id/pause`, `POST /webhooks/:id/resume` (both idempotent, return the subscription). 404s name the resource and id like the other routes (see api/test/not-found-messages.test.ts). 400 on a bad body, naming the field.

## Event (table `webhook_events`)
`id`, `type`, `service_id` (nullable), `payload` (JSON text), `created_at`. Recorded once when something happens, whether or not anyone subscribes. Types are the six above plus `webhook.ping` (test pings only, never matched by a normal subscription).
Delivered body (the exact bytes that are signed):
`{"id": <event id>, "type": "...", "created_at": "<ISO>", "data": {...}}`
`data` per type:
- incident.created / incident.acknowledged / incident.resolved / incident.escalated: `{incident: {id, service_id, title, severity, status, assignee, created_at, acknowledged_at, resolved_at}}`; escalated adds `escalation: {from_name, to_name}`. (Internal incident fields are fine here: webhooks are an internal integration, unlike /public.)
- budget.alert: `{service_id, alert: {id, triggered_at, burn_rate_1h, threshold}}`
- maintenance.started: `{maintenance: {id, service_id, title, description, starts_at, ends_at}}`
- webhook.ping: `{message: "Tidepool test ping", subscription_id}`

## Matching and delivery rows (table `webhook_deliveries`)
When an event is recorded, one delivery row is created per matching subscription, in the same transaction: not paused, `event_types` contains the type, and `service_id` is null or equals the event's `service_id`. Matching is decided at record time; later pausing/editing does not rewrite existing rows, but a delivery whose subscription is paused when it comes due is not sent (it stays pending and is sent after resume).
Delivery: `id`, `event_id`, `subscription_id` (cascade delete), `status` (`pending` | `succeeded` | `failed`), `attempt_count`, `next_attempt_at` (null once finished), `created_at`, `updated_at`.

## Attempts (table `webhook_attempts`)
`id`, `delivery_id` (cascade delete), `attempt` (1-based), `started_at`, `duration_ms`, `status_code` (null if no response), `error` (null on success; short message such as "timeout" or the network error text, max 500 chars), `succeeded` (boolean). Response bodies are NOT stored.

## HTTP request and retry rules
- `POST <url>`, body = the JSON above, headers: `Content-Type: application/json`, `User-Agent: Tidepool-Webhooks/1`, `X-Tidepool-Event: <type>`, `X-Tidepool-Delivery: <delivery id>`, `X-Tidepool-Timestamp: <unix seconds>`, `X-Tidepool-Signature: sha256=<lowercase hex HMAC-SHA256(secret, raw body)>`. The signature covers the raw body only (no timestamp prefix).
- An attempt succeeds on any 2xx. Redirects are not followed (a 3xx is a failure). Timeout 10 s (`WEBHOOK_TIMEOUT_MS`).
- Failure schedules the next attempt with exponential backoff: delay = 30 s * 2^(attempt-1) (30 s, 1 m, 2 m, 4 m, ...) capped at 1 h. Max attempts 6 (`WEBHOOK_MAX_ATTEMPTS`); after the last failed attempt the delivery is `failed` with `next_attempt_at` null.
- Worker: same shape as `escalation-worker.ts` / `budget-alert-worker.ts` (`startXWorker(db, {intervalMs, now?, fetch?, onError?}) -> {stop()}`), tick interval `WEBHOOK_TICK_MS` (default 5000, 0 disables), started in `api/src/index.ts`. A tick sends every pending delivery whose `next_attempt_at <= now` (bounded per tick, sequential or small concurrency is the implementer's choice). It must not send the same delivery twice if a tick overlaps a slow one.
- Manual redeliver of an event to one subscription = a NEW delivery row (same event, same subscription), pending and due now, attempt_count 0, so the history of the old delivery stays intact. It works for any delivery status, and is rejected with 409 if the subscription is paused.
- Test ping: records a `webhook.ping` event, creates one delivery for that subscription only (ignores its event_types/service filter, works even when paused), sends it inline once (single attempt, no retries, a failure is logged as `failed`), and returns the delivery and its attempt.

## Delivery log API
- `GET /webhooks/:id/deliveries`: newest first, filters `status`, `event_type`, `limit` (default 50, max 200) and `before` (delivery id cursor). Each item: delivery fields plus `event: {id, type, created_at}` and `attempts: [...]` (oldest first).
- `GET /webhooks/:id/deliveries/:deliveryId` (404 if the delivery belongs to another subscription).
- `POST /webhooks/:id/deliveries/:deliveryId/redeliver` (201, returns the new delivery; 409 if paused).
- `POST /webhooks/:id/ping` (200, returns `{delivery, attempt}`).
- Retention: not part of this milestone.

## Out of scope
Per-subscription custom headers, payload templates, secret-rotation grace periods, auth on the API, delivery-log retention/pruning.
