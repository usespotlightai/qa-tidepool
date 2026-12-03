# Design: multiple organisations in one Tidepool

Status: proposal. Design only; no code changes come with this document.

Two companies want to share one Tidepool deployment. This document describes how: the data model, how every table and endpoint is scoped, auth, migration of the current single-tenant data, the public status page per org, and what breaks for webhooks, ingest, the CLI, the web UI and probes.

## Open questions for the team

Each has a recommended answer, which the rest of the document assumes. Questions 1, 2 and 8 change the design most.

1. **Isolation level.** Logical (one SQLite database, an `org_id` column) or hard (one SQLite file or one deployment per org, per-org encryption keys)? Recommended: logical. If hard: the file-per-org alternative below becomes the design, and sections 3 and 4 shrink to connection routing.
2. **Users and login.** There is no user model today. `X-Tidepool-User` is only a header, and SPEC treats auth as out of scope. Can one person belong to several orgs? How does the web UI log in (SSO, or an org-bound key behind a proxy)? Recommended for v1: org-bound API keys only, no user accounts, and the web UI sits behind a proxy that injects a key. Real users and SSO come later.
3. **Public URL scheme.** Path (`/status/:slug`) or host per org (`slug.status.example.com`)? Recommended: path, since it needs no DNS or wildcard certificates. A host scheme only adds a host-to-slug lookup in front of the same endpoints.
4. **Ingest.** One ingest instance per org (recommended for v1) or one multi-org ingest? Changes section 8.
5. **Secret keys.** One shared `TIDEPOOL_SECRET_KEY` for webhook signing secrets and Slack URLs (recommended), or one per org? Per-org keys need a key store and a rotation story.
6. **Ids.** Global autoincrement ids reveal the other org's volume (an org that creates incident 5000 tells everyone about the load). Accept (recommended) or number per org? Per-org numbering changes every URL and every foreign key.
7. **Org offboarding and deletion.** Not designed here. Incident children do not cascade (M-15), so deleting an org needs explicit child deletes. That is data deletion, so a person decides it, and it is out of the first phase.
8. **One-way migration.** Once a second org exists, the global unique service-name index is replaced by a per-org one, and the old index cannot come back. Is that acceptable, or do you want a rollback path (for example, keep a pre-migration database backup and forbid org 2 until the team signs off)?
9. **Unscoped public endpoints.** What happens to `GET /public/status`, `/public/uptime` and `/public/incidents`? Recommended: they serve the default org only while `TIDEPOOL_PUBLIC_DEFAULT_ORG` is set, then are retired.

## 1. Goals and non-goals

Goals: an org's data and traffic are invisible to other orgs; the existing deployment keeps working untouched until an operator opts in; the migration deletes nothing.

Non-goals: see Out of scope at the end.

## 2. Data model

Two new tables.

- `orgs`: `id`, `slug` (unique), `name`, `created_at`, `disabled_at`. Slugs are lower-case, URL-safe, and checked against a reserved list (`admin`, `public`, `health`, `status`, and similar) at creation.
- `api_keys`: `id`, `org_id`, `key_hash`, `prefix`, `label`, `role`, `created_at`, `revoked_at`, `last_used_at`. Only a hash is stored. The prefix (first few characters) lets an operator identify a key. The plaintext is shown once at issue.

The org of a request comes only from the key. It is never read from a client-supplied header or body.

## 3. Table-by-table scoping

Rule: a table gets a direct `org_id` when a join cannot scope it, or when a hot query needs it in an index. Everything else is scoped through its parent and gets no column.

| Table | Scoping | Notes |
| --- | --- | --- |
| `orgs`, `api_keys` | new | See section 2. |
| `services` | direct `org_id` | `idx_services_name_unique` becomes unique on `(org_id, lower(trim(name)))`. |
| `incidents` | direct `org_id` | Denormalised from the service so keyset paging can use `(org_id, created_at, id)` (M-19). Must equal the service's org. |
| `oncall_rotations` | direct `org_id` | Keyed by free-text team, so no join exists. `UNIQUE(team, position)` becomes `(org_id, team, position)`. |
| `notification_channels` | direct `org_id` | Keyed by team. |
| `webhook_subscriptions` | direct `org_id` | `service_id` is nullable (all services), so a join cannot scope it. |
| `webhook_events` | direct `org_id` | Event-time org, used by record-time matching. |
| `incident_timeline`, `incident_escalations`, `incident_updates`, `incident_tags`, `postmortems`, `action_items` | via `incidents` | |
| `service_rotations`, `service_rotation_people`, `budget_alerts`, `maintenance_windows`, `probe_results` | via `services` | |
| `webhook_deliveries`, `webhook_attempts` | via `webhook_subscriptions` | |
| `service_name_migrations` | via `services` | Migration bookkeeping. |

Adding an index to `incidents` breaks `api/test/db-owner.test.ts`, which asserts the exact index list (M-20). The implementation must update it in the same change.

## 4. Endpoint scoping

Rules for every endpoint:

- Every query filters by the caller's org.
- A cross-org id returns the same 404 text as a missing id (see `api/test/not-found-messages.test.ts`), never 403, so existence is not revealed.
- A body-supplied `service_id` must belong to the caller's org, else the existing 404. This covers incident create, webhook subscriptions, probe batches and maintenance windows.
- `team` is a per-org namespace.
- `/health` and `/healthz` stay unauthenticated and org-less.

Mechanism: auth middleware resolves the key and sets the org on the Hono context. `RouteDeps` gains an org accessor, and no route builds SQL without it. One cross-org test iterates all registered routes with org B's key against org A's ids and expects 404 everywhere.

Per module in `api/src/routes/index.ts`:

- **healthz**: unauthenticated, org-less.
- **services**: list and CRUD filter by org. Name uniqueness is per org.
- **incidents**: list, get, create, acknowledge and resolve filter by org. The owner filter (M-2) and tag filters apply inside the org.
- **timeline**: scoped through the incident.
- **incident-export**: scoped through the incident.
- **public-updates**: authenticated writes are scoped through the incident. Public reads are described in section 7.
- **escalations**: scoped through the incident. The escalation worker acts per row.
- **postmortems**: scoped through the incident.
- **action-items**: scoped through the incident. Cross-incident listings filter by org.
- **slo**: scoped through the service.
- **maintenance**: `service_id` in the body must belong to the org. Reads are scoped through the service.
- **public** (status page): see section 7.
- **metrics**: despite the name, `GET /metrics` returns incident MTTA statistics, not Prometheus. It is scoped like the reports.
- **reports-response-times, reports-volume, reports-incidents-csv, reports-weekly**: filter by org, and a `team` filter is within the org.
- **probes**: a batch whose `service_id` is foreign is rejected as 404. Reads are scoped through the service.
- **oncall**: `/oncall/:team` is per org, and `oncall_rotations` rows carry `org_id`.
- **webhooks**: subscriptions are org-scoped. `service_id` must be in the org, and null means all of that org's services.
- **webhook-deliveries**: scoped through the subscription. Test ping and redeliver are included.
- **channels**: `/teams/:team/channels` is per org.

A new `GET /whoami` returns the org slug, name and key label for the caller's key.

## 5. Auth

- `Authorization: Bearer <key>` on every endpoint except `/health*` and the `/public/...` routes. A missing or unknown key is 401. A revoked key, or a key of a disabled org, is 401 with the same body.
- Operator endpoints `POST /admin/orgs` and key issue and revoke are guarded by the environment variable `TIDEPOOL_ADMIN_TOKEN`, and are disabled when it is unset.
- Transition mode: `TIDEPOOL_AUTH=optional` maps keyless requests to the default org. Startup refuses to run in optional mode once more than one org exists.
- Rate limit: `api/src/rate-limit.ts` is per IP today (M-3). Two orgs behind one NAT would share a bucket, so key it by key id, and by IP for keyless requests. Keep 429 with Retry-After, and the `/healthz` exemption. Public endpoints stay per IP, shared across slugs.

## 6. Migration of single-tenant data

Written as idempotent `ensure*()` functions in `applySchema`, checked via `PRAGMA table_info`, inside its single transaction (M-10).

1. Create `orgs` and `api_keys`.
2. Insert the default org (slug from an environment variable, default `default`).
3. For each table in the direct-column list, `ALTER TABLE ADD COLUMN org_id` (nullable), then backfill with the default org id.
4. Swap the unique indexes to their per-org form.
5. Log `migration orgs_backfill rows=<n>`, in the existing `console.info('migration …')` style.

SQLite cannot add NOT NULL through ALTER. Fresh databases get `NOT NULL` in `CREATE TABLE`. Upgraded databases get `BEFORE INSERT` triggers that reject a null `org_id`. Do not use `DEFAULT 1`: a forgotten insert would silently land in org 1.

Nothing is deleted. The only rewrite is the added column. Webhook payload bodies are not changed (see section 8).

Rollout order: deploy the schema, create the default org's key, hand it to the existing CLI, ingest and probe clients, flip auth to required, then add org 2. The swap in step 4 is the one-way part (open question 8).

## 7. Public status page per org

- API: `GET /public/orgs/:slug/status`, `/uptime` and `/incidents`. Responses add `org: {slug, name}`.
- Web: `/status/:slug`, outside the Layout, as today.
- An unknown or disabled slug returns the same 404.
- The non-exposure list from SPEC "Public status" applies unchanged.
- The unscoped `/public/*` endpoints follow open question 9.

## 8. What breaks, per consumer

**Outbound webhooks**

- Subscriptions are org-scoped, and `service_id` must be in the org. A null `service_id` now means all of that org's services.
- Record-time matching in `webhook-events.ts` must add `org_id = event.org_id`. This is the highest-risk line in the design: without it, org B's receivers get org A's incidents. It needs a dedicated test with two orgs.
- Add an `X-Tidepool-Org: <slug>` header. Payloads are untouched, because `webhook_events.payload` is stored JSON and changing its shape would mean rewriting queued payloads (M-10). Receivers that share one URL across orgs must read the header.
- The signing secret stays per subscription.

**Inbound (ingest)**

- `ingest/src/ingest/tidepool.py` calls the API without auth, and keys its store by fingerprint with a single `PAGERDUTY_WEBHOOK_SECRET`. It needs a `TIDEPOOL_API_KEY`. A 401 or 403 must be non-retryable and logged, unlike 429 and 5xx (M-3).
- Recommended: one instance per org, which needs no code beyond the key. A shared instance is ruled out because the same fingerprint from two orgs would collide in the store, and one webhook secret would serve both.

**CLI**

- New global `--token` / `TIDEPOOL_TOKEN`, sent as the Bearer header by `cli/src/client.ts`. Per M-18 it must be declared in every command's own `parseArgs` options (all of `cli/src/commands/*.ts`), or strict parsing exits 2.
- New `tidepool whoami`, backed by `GET /whoami`.
- `tidepool status` uses the public endpoints and needs `--org <slug>` or `TIDEPOOL_ORG`.
- A 401 gets its own message and exit code.

**Web and probes**: both need an org-bound credential. Probes post batches and get 404 for a foreign `service_id`.

**Workers**: the escalation, budget, maintenance and webhook workers stay global and act per row. `loadChannelsForTeam(db, box, team)` in `notification-channels.ts` must take `org_id`, because team names now collide across orgs.

## 9. Observability

None exists for this today: `GET /metrics` is not an ops endpoint, and `/healthz` only checks the database. The implementation adds structured JSON log lines carrying `org_id`:

- `auth.denied` with a reason (missing, unknown, revoked, disabled org);
- `tenant.cross_org_denied`, when a key reaches for an id of another org;
- `org.created`, `key.issued`, `key.revoked`;
- the migration line from section 6.

Alerts to define on them: any `tenant.cross_org_denied` beyond a plain 404 probe, a spike in 401s, and per-org 429 counts. There is no alerting hook yet, so until one exists the alert is a log search.

## 10. Alternative considered: SQLite file per org

Hard isolation, and a leak by a missed `WHERE` becomes impossible. It costs per-org worker loops, connection routing, cross-org admin tooling, and a more complex reports story. It stays the documented fallback if the answer to question 1 is that isolation must be hard.

## Out of scope

- Org deletion and offboarding (question 7).
- Per-org billing and quotas.
- SSO and user management.
- Per-org ids (question 6) and per-org encryption keys (question 5), unless the answers change.
- Any code.
