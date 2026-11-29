# Tidepool spec

## Domain
- **Service**: something that can break (`id`, `name`, `owner_team`, `priority` 1–5, default 3).
- **Incident**: `id`, `service_id`, `title`, `severity` (SEV1–SEV4), `status` (`triggered` → `acknowledged` → `resolved`), `created_at`, `acknowledged_at`, `resolved_at`, `assignee`, `owner_name`, `owner_email` (owner is a person; both set or both null; separate from `assignee`).
  - `PATCH /incidents/:id/owner`: body `{name, email}` sets the owner, `null` clears it; 200 with the incident, 400 on a bad body, 404 on an unknown id. Adds no timeline entry.
- **Timeline entry**: append-only notes and status changes on an incident.
- **Postmortem**: `id`, `incident_id` (unique), `summary`, `impact`, `root_cause`, `timeline` (array of `{at, kind: note|status_change|escalation, text}`), `state` (`draft`, `in_review`, `published`), `created_at`, `updated_at`, `published_at`. Only a resolved SEV1/SEV2 incident can have one (409 otherwise, and 409 if one exists). Created in `draft` with empty text fields; the server drafts the timeline from the incident's notes, status changes and escalations, plus creation and resolution when no status change already covers them. Editable via `PATCH` while `draft` or `in_review`. State moves: `draft -> in_review` (`POST /postmortems/:id/submit`), `in_review -> draft` (`/return`), `in_review -> published` (`/publish`, sets `published_at`); nothing else is legal (409), and `published` is terminal. Submit and publish require non-empty (after trim) `summary`, `impact` and `root_cause` (400 listing the missing ones). A published postmortem is read-only: `PATCH` returns 409 (checked before the body is validated). Action items stay editable after publish.
- **Action item**: `id`, `postmortem_id` (cascade delete), `title` (non-empty, max 200), `owner_email` (valid email, trimmed, case preserved; compare case-insensitively), `due_date` (`YYYY-MM-DD`), `status` (`open`, `done`), `created_at`, `updated_at`, `completed_at` (set when status becomes `done`, cleared on reopen). Allowed on a postmortem in any state, including `published`. `GET /postmortems/:id` includes `action_items`. `GET /action-items` lists items across all postmortems and services (filters `overdue`, `status`, `owner`, `service_id`; ordered by `due_date`, then `id`), adding `incident_id`, `service_id`, `service_name` and `overdue`. An item is overdue when `status` is `open` and `due_date` is strictly before today in UTC (by the injected clock); done items are never overdue.
- **On-call schedule**: weekly rotation of people per team; "who is on call now" is derived.

## Milestones
1. API: CRUD for services and incidents, status transitions with validation (no resolve before acknowledge, except SEV4), timeline, SQLite persistence, tests.
2. On-call: rotations, `GET /oncall/:team` (who is on call now), auto-assign new incidents to the current on-call person.
3. Web: incident list with filters, incident detail with timeline, acknowledge/resolve buttons, service list.
4. Metrics: MTTA / MTTR per service over a time window, `GET /metrics`.
5. CI: lint, typecheck, tests on every PR (GitHub Actions).
6. CLI: `tidepool` command to list, show, acknowledge, resolve and note incidents and see who is on call.
7. Reliability: SLO reports, `GET /services/:id/slo` and `GET /slo`. Window is 30 days; downtime = time SEV1/SEV2 incidents were open (created to resolved, or to now if unresolved), overlaps counted once; burn rate = (downtime in lookback / lookback) / (1 - target), for lookbacks of 1h and 6h back from now; `remaining_seconds` may be negative. Budget alerts: a service whose 1h burn rate is >= `SLO_BURN_THRESHOLD` (default 14.4) gets one open alert (table `budget_alerts`, at most one open per service); it resolves when the rate drops below. Evaluated by a worker (`BUDGET_ALERT_TICK_MS`) and on every SLO read. SLO responses carry `alert` (`{id, triggered_at, burn_rate_1h, threshold}` or null); `GET /services/:id/alerts` lists alerts newest first.

## Rules
- TypeScript strict mode everywhere. No `any`.
- Every endpoint has tests.
- Keep PRs small and focused.
