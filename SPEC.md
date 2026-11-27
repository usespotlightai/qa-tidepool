# Tidepool spec

## Domain
- **Service**: something that can break (`id`, `name`, `owner_team`).
- **Incident**: `id`, `service_id`, `title`, `severity` (SEV1–SEV4), `status` (`triggered` → `acknowledged` → `resolved`), `created_at`, `acknowledged_at`, `resolved_at`, `assignee`, `owner_name`, `owner_email` (owner is a person; both set or both null; separate from `assignee`).
  - `PATCH /incidents/:id/owner`: body `{name, email}` sets the owner, `null` clears it; 200 with the incident, 400 on a bad body, 404 on an unknown id. Adds no timeline entry.
- **Timeline entry**: append-only notes and status changes on an incident.
- **On-call schedule**: weekly rotation of people per team; "who is on call now" is derived.

## Milestones
1. API: CRUD for services and incidents, status transitions with validation (no resolve before acknowledge, except SEV4), timeline, SQLite persistence, tests.
2. On-call: rotations, `GET /oncall/:team` (who is on call now), auto-assign new incidents to the current on-call person.
3. Web: incident list with filters, incident detail with timeline, acknowledge/resolve buttons, service list.
4. Metrics: MTTA / MTTR per service over a time window, `GET /metrics`.
5. CI: lint, typecheck, tests on every PR (GitHub Actions).

## Rules
- TypeScript strict mode everywhere. No `any`.
- Every endpoint has tests.
- Keep PRs small and focused.
- PR titles read "Area: summary", with the area in lowercase (api, web, ci, docs) and the summary in the imperative mood, e.g. "api: add GET /healthz". Don't add a "(#n)" suffix; the squash merge adds it. Series PRs may use "Feature n/m: summary", as in "Web 2/4: ...".
