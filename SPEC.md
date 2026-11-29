# Tidepool spec

## Domain
- **Service**: something that can break (`id`, `name`, `owner_team`, `priority` 1–5, default 3).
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
6. CLI: `tidepool` command to list, show, acknowledge, resolve and note incidents and see who is on call.

## Rules
- TypeScript strict mode everywhere. No `any`.
- Every endpoint has tests.
- Keep PRs small and focused.
