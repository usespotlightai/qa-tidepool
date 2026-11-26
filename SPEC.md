# Tidepool spec

## Domain
- **Service**: something that can break (`id`, `name`, `owner_team`).
- **Incident**: `id`, `service_id`, `title`, `severity` (SEV1–SEV4), `status` (`triggered` → `acknowledged` → `resolved`), `created_at`, `acknowledged_at`, `resolved_at`, `assignee`.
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
