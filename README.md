# Tidepool

A small incident and on-call tracker for engineering teams.

- **api/**: TypeScript HTTP API (Hono on Node 22), SQLite storage, Vitest tests
- **web/**: React + Vite single-page app that talks to the API
- **deploy/terraform/**: Terraform module for ECS Fargate behind an ALB (validate only, never applied from CI; see its README)
- **cli/**: `tidepool` command for working an incident from the terminal (`oncall <name|id>`, `oncall --all [--json]` (every team's current on-call person and shift end), `oncall next <team> [--json]` (the team's next weekly shift, shown in `--tz` as UTC-midnight week boundaries; `next` is reserved, so a service named "next" is looked up by id), `oncall set <team> --people <name,name,...> --start YYYY-MM-DD [--json]` (replaces the team's rotation via `POST /oncall/:team/rotation`; `set` is reserved like `next`), `slo [service] [--team <name>] [--json] [--alerts]` (`--team` filters by owner team, `--json` prints the array, `--alerts` lists the service's budget alerts, newest first), `status [service] [--days 1-90] [--json]`, `postmortem <incident id> [--json]` (an incident's postmortem and action items), `postmortem create <incident id> [--json]` (creates the postmortem; a 404 or 409 exits 1 with the API message), `postmortem list [--state draft|in_review|published] [--json]` (postmortems with incident, state and creation time, newest first), `maintenance list|create|edit|cancel` (cancel prompts unless --yes is passed), `webhooks list|create|pause|resume|delete|deliveries|redeliver|ping` (the create destination is `--target`, since `--url` is the API base; `webhooks deliveries <id> [--status] [--event] [--since <duration|date>] [--limit 1-200] [--attempts] [--json]` lists the delivery log newest first (`--since` keeps deliveries created at or after a duration ago (30m, 2h, 1d, 1w), a `YYYY-MM-DD` date (UTC) or an ISO-8601 time with an offset, sent to the API as `since`; anything else is a usage error, exit 2), and `webhooks redeliver <id> <delivery-id>` prints the delivery id, exiting 1 with a hint to resume if the subscription is paused; `webhooks ping <id> [--json]` sends a test ping and prints the status code and duration, exiting 1 if the delivery fails; delete prompts unless --yes is passed) `services list [--archived] [--team <name>] [--search <text>]|create <name> --team <team>|archive|unarchive <name|id>` (archived services are hidden from the default list), `services update <name|id> [--name <n>] [--team <t>] [--priority 1-5] [--slo <90-99.999>] [--escalation-timeout <minutes>] [--json]` (sends `PATCH /services/:id` with only the given fields, at least one required; the API's limits are not checked in the CLI, its validation message is printed and the exit code is 1), `channels list [--kind email|slack]|add|rename|remove` (manage a team's notification channels by team name; the new name is the remaining arguments after the channel id; the Slack webhook URL is never printed), `export incidents|<id>` (`export <id> [--format json|md] [--out|--output <file>]` exports one incident as JSON or Markdown), `timeline <id> [--kind <kind>] [--since <duration>] [--limit <n>] [--json]` (an incident's timeline, oldest first; `--kind` is one of note, status_change, escalation, notification, sent to the API as `kind`, anything else is a usage error; duration is an integer plus m, h, d or w), `report [[--from] [--to] | [--week <YYYY-Www>]] [--team] [--service <name|id>] [--include-loadtest] [--json]` (weekly report: response times, volume, SLO budget, open action items; `--service` limits it to one active service and is sent as `service_id`, an unknown or ambiguous service is a usage error (exit 2); `loadtest-` services are left out unless `--include-loadtest` is passed), `action-items [--overdue] [--done] [--owner <email>] [--service <name|id>] [--team <name>] [--json]` (open action items across all postmortems, ordered by due date; `--done` lists completed items instead, with the same filters and formats, and `--done` with `--overdue` is a usage error (exit 2) since completed items are never overdue; `--owner` is an exact, case-insensitive email match; `--service` limits to one active service and is sent as `service_id`, an unknown service exits 1; `--team` limits to items whose incident's service is owned by that team, is sent as `team`, is an exact, case-sensitive match (an unknown team prints the empty-state message), and a blank value is a usage error (exit 2); the flags combine), `action-items done|reopen <id> [--json]` (sends `PATCH /action-items/:id` with the status and prints `#<id> done|reopened — <title>`; an unknown id exits 1 naming it), `tags [--json]` (tags in use with their incident counts from `GET /tags`, sorted by tag; prints `no tags` when there are none), `import <file|->` (creates an incident from an incident export JSON and replays its notes; see the import section for what is imported and dropped), `completion bash|zsh` (prints a shell completion script for command and subcommand names; needs no API URL) and `incidents list|show|ack|resolve|reopen|note|tag|owner|watch|edit`), zero runtime dependencies

See [SPEC.md](SPEC.md) for what to build. Work is planned and built by coding agents through Spotlight.

## Running

Start the API (port 3000), then the web app, which proxies `/api/*` to it:

```
npm run dev -w api
npm run dev -w web
```

On call? See [RUNBOOK.md](RUNBOOK.md) for health checks, failure modes, logs and restart steps.

## Running with Docker

The build context is the repo root (the npm workspaces share one lockfile):

```
docker build -f api/Dockerfile -t tidepool-api .
docker build -f web/Dockerfile -t tidepool-web .
```

```
docker network create tidepool
docker run -d --name api --network tidepool -v tidepool-data:/data tidepool-api
docker run -d --network tidepool -p 8081:80 -e API_UPSTREAM=http://api:3000 tidepool-web
```

- api: `TIDEPOOL_SECRET_KEY` (see "Secret encryption at rest"; the compose file sets a development key only), `PORT` (default 3000; must be an integer from 1 to 65535, otherwise the api logs `config.port_invalid` and exits with status 1 at startup), `DB_PATH` (default `/data/tidepool.sqlite`; mount a volume on `/data`), `SHUTDOWN_TIMEOUT_MS` (default 8000; milliseconds to wait for in-flight requests to finish before forcing exit on SIGTERM/SIGINT). The image runs the compiled output (`node dist/index.js`) as the non-root `node` user and has a `/healthz` healthcheck.
- web: nginx on port 80 serves the SPA and proxies `/api/*` to `API_UPSTREAM` (default `http://api:3000`) with the prefix stripped. nginx resolves that host at startup, so the api name must resolve before web starts. `GET /healthz` on web does not depend on the api.
- The API has no authentication (a known gap): do not expose it publicly.

### ingest and probe images

Build contexts are the service directories:

```
docker build -t tidepool-ingest ingest/
docker build -t tidepool-probe probe/
```

```
docker run -d --network tidepool -v ingest-data:/data -e TIDEPOOL_API_URL=http://api:3000 tidepool-ingest
docker run -d --network tidepool -e TIDEPOOL_API_URL=http://api:3000 -v $PWD/probe.json:/etc/probe/config.json:ro tidepool-probe
```

- ingest: listens on `INGEST_HOST` (default `0.0.0.0`; an IPv4 address such as `127.0.0.1` behind a sidecar; the healthcheck calls `127.0.0.1`, so any other specific address makes it fail) and `INGEST_PORT` (default 8080), keeps its SQLite file at `INGEST_DB_PATH` (default `/data/ingest.sqlite`; mount a volume on `/data`). `TIDEPOOL_API_URL` is required; the container exits at startup if it is missing or does not start with `http://` or `https://`. It also exits at startup (code 2, `startup.failed`) if the directory of `INGEST_DB_PATH` is missing or not writable; it does not create it. Runs as non-root and has a `/healthz` healthcheck.
- probe: no listener and no healthcheck. Reads its JSON config from `PROBE_CONFIG_JSON` if set, else the file at `PROBE_CONFIG` (default `/etc/probe/config.json`, mounted). Distroless image, non-root, no shell.
- Neither image adds authentication to the API (a known gap): keep them on a private network.

### Compose and smoke test

`docker-compose.yml` runs the whole stack (api, web, ingest, probe) with named volumes for the api and ingest databases:

```
docker compose up -d --build --wait
docker compose down -v      # stop and delete the volumes
```

- Host ports: api 3000, ingest 8080, web 8081 (the SPA, with `/api/*` proxied to the api). The probe has no port.
- The probe reads `deploy/compose/probe.json` (5 s interval; it checks the api and web `/healthz`, plus one probe expecting status 418 that is always down) and reports as `service_id` 1, so it needs a service with id 1. The probe starts before that service exists, so its first cycles get 404 and are dropped; this is expected and later cycles succeed.
- `scripts/smoke.sh` (bash, curl and jq only) checks the stack end to end: creates a service, sends an Alertmanager firing payload to ingest twice (one incident), sends resolved (incident resolved), waits for probe results in `GET /probes`, checks `GET /public/status` lists the service, and calls web `/api/health`. It prints `FAILED at step: ...` and exits non-zero on failure.
- It starts the stack itself if the api is not answering and tears it down (`down -v`) only in that case. Env: `API_URL`, `INGEST_URL`, `WEB_URL`, `SMOKE_TIMEOUT` (seconds, default 60), `SMOKE_NO_UP=1` (use a running stack; never start or stop it). It needs a fresh api volume, so the new service gets id 1; otherwise it tells you to run `docker compose down -v`.
- `/public/status` is not probe-derived yet, so the script does not assert a down status.
- The API has no authentication (a known gap): the published ports are for local use only.

## Pages and endpoints

API reference: [`api/openapi.yaml`](api/openapi.yaml) is the OpenAPI 3.1 document for every API route. `api/test/openapi.test.ts` fails when a route and the document disagree (methods and paths only; request and response schemas are not checked against live responses).

Web routes (`web/src/App.tsx`):

- `/`: redirects to `/incidents`
- `/incidents`: list of incidents with a title search box (sent as `q=`, trimmed, case-insensitive substring; kept in the URL as `?q=` and applied 250 ms after typing stops; a term over 200 characters or blank in the URL is not sent; combines with the filters below; "Clear filters" empties it) and filters (status, severity, service, owner, responder (options from the loaded incidents, sent as `responder=`; choosing one clears "Unassigned only" and vice versa, as the API rejects both together), tag, "Show older", "Unassigned only" = no responder, sent as `unassigned=true`) sort (newest first by default, `order=asc` for oldest first) and From/To created dates (UTC days, `?from=YYYY-MM-DD` and `?to=YYYY-MM-DD`, sent as `created_after` at 00:00:00.000Z and `created_before` at 23:59:59.999Z so the To day is included; an invalid date in the URL is ignored, and From after To shows a message and sends no request), kept in the URL; a New incident button opens a form (service from the non-archived services, title of 1-200 characters, severity defaulting to SEV3) that sends `POST /incidents` and then opens the new incident; API validation errors show on their field, other errors (such as 409 for an archived service) above the submit button
- `/incidents/:id`: incident detail with status, a service name that links to the service page, the responder ("Unassigned" when none) with a Responder name field and Set responder button (sends the trimmed name as `responder` in `PATCH /incidents/:id`) and an Unassign button shown while the incident has a responder (sends `responder: null`; the API's validation message is shown on error), the owner's name and email (a mailto link; "Unowned" when none) with a form to set the owner (name and email, sent as `PATCH /incidents/:id/owner`) and a Clear owner button shown while the incident has an owner (the API's validation message is shown on error), an Edit button that opens a form for title (1-200 characters) and severity (sent as `PATCH /incidents/:id` with only the changed fields; the API's validation message is shown on error), timeline (a "Notes only" checkbox hides non-note entries; local state, not in the URL), escalations, tags (editable, saved together with a Save tags button; the API's validation message is shown on error), watchers (editable), public updates (listed newest first, with a form to post one: status and a message of 1-280 characters), a note form (body capped at 2000 characters with a characters-remaining counter; optional author field), and a postmortem link
- `/action-items`: table of action items with Title, Owner, Due date, Status (with Overdue label), Service, and Postmortem link; filters by "Overdue only", Status (open/done), Service (`?service_id=<id>`, kept in the URL; an invalid value is ignored) and Owner (`?owner=<email>`, kept in the URL; case-insensitive; an invalid value is ignored but still sent to the API) and Team (`?team=<name>`, kept in the URL and sent as `team=`; options are the owner teams of the active services, exact and case-sensitive; independent of the Service filter, so a mismatched pair shows "No action items found."; an unknown team is still sent and shown as an option; a blank value is ignored); "Mark done" button for open items and "Reopen" button for done items
- `/incidents/:id/postmortem`: postmortem page for an incident (creates one if none exists and applicable); sections for summary, impact, root cause, timeline, and action items (table of title, owner, due date and status, with overdue items marked; "No action items." when none; each row has a Mark done button (open items) or Reopen button (done items), in every state, that sends `PATCH /action-items/:id` with the new status, updates the row and its Overdue label from the response, drops the row without an alert if the API says it is gone, and shows an alert on any other error; each row also has a Delete button, in every state, that confirms then calls `DELETE /action-items/:id` and removes the row, also when the API says it is already gone, and shows an alert on any other error; a form to add action items (title 1-200 chars, owner email, due date) calls `POST /postmortems/:id/action-items` and shows the new item in the list without reload, in every state); while editable, summary, impact and root cause are each capped at 10000 characters (pastes are truncated) with a characters-remaining counter under each; states are draft, in_review, and published (read-only); submit for review, return to draft, or publish
- `/services`: list of services, each linked to its detail page and its owner team linked to the team's channels page; search box filtering by name through `GET /services?q=` (term kept in the URL as `?q=`, applied 250 ms after typing stops, combined with "Show archived", which is kept in the URL as `?archived=true`; unticked leaves it out and any other value means unticked); "Owner team" filter (All teams or one team, kept in the URL as `?team=`; filtered in the browser, exact and case-sensitive; an unknown team stays selected with "No services found." and a "Clear filter" button); the Name and Priority headers are buttons that sort in the browser (ascending, descending, then back to id order; kept in the URL as `?sort=name|priority&dir=asc|desc`; ties by id; no params or an invalid `sort` means id order, an invalid `dir` means `asc`)
- `/services/:id`: service detail with name, Archived marker and archive/unarchive button, a Delete service button (asks for confirmation, naming what is deleted with the service, then sends `DELETE /services/:id` and returns to `/services`; a service with incidents shows the API's 409 message suggesting archiving instead, and any other error is shown on the page), an Edit form for the name and owner team (sends `PATCH /services/:id` with only the changed fields; a taken name shows "service name already in use" and keeps the form open; refreshes the page and the services list), owner team (linked to its channels page), priority, SLO target (`N%`), escalation timeout (`N min`), an Edit settings form for priority, SLO target and escalation timeout (sends only the changed fields with `PATCH /services/:id` and shows the API's validation messages), Incidents section (open incident total, per-severity counts and when the last incident was resolved, from `GET /services/:id/stats`; an error there stays inside the section), Error budget alerts section (the newest 10 budget alerts with trigger time in the chosen time zone, 1h burn rate and Open or Resolved, from `GET /services/:id/alerts?limit=10`; "No budget alerts" when empty; older alerts are not shown; an error there stays inside the section), Recent incidents section (the newest 5 incidents with title link, severity and status, from `GET /services/:id/incidents?limit=5`; "No incidents yet" when empty; an error there stays inside the section), On-call section (who is on call now, rotation), and Maintenance section (list and schedule maintenance; edit the title, description and times of a scheduled window inline)
- `/teams/:team/channels`: list, add and remove a team's notification channels (email or Slack); filter by All/Email/Slack via `?kind=` (sent to the API as `kind`); reached from the owner team on the services list and on the service detail page
- `/notifications`: manage webhook subscriptions (list, filter by All/Active/Paused via `?status=` and by service via `?service_id=<id>` (`all` for subscriptions without a service), create with one-time secret, edit, pause/resume, delete); each row links to its deliveries
- `/notifications/:id`: webhook delivery log (status and event type filters, load more, attempts; each delivery shows its creation time and each attempt its start time in the selected time zone), redeliver, and send test ping
- `/slo`: per-service SLO report for the last 30 days with Target, Availability, Error budget, Burn 1h, Burn 6h, and Alert; a "Sort by" select (Name, Least budget left) is kept in the URL as `?sort=budget` (name order is the default and leaves `sort` out; an unknown value means name order; ties by name); an "Open alerts only" checkbox is kept in the URL as `?open_alerts=true` (any other value means off) and hides services without an open alert, showing "No services with an open alert." when none remain; the filter is client-side
- `/reports`: MTTA/MTTR per service and team (median, p90), weekly incident volume by severity (SVG chart), and CSV download for a UTC date range (default last 30 days, optional team and severity); Last 7 days, Last 30 days and Last 90 days buttons set From and To to that many UTC days ending today (today included); a Service select (single service, ANDed with team) filters response times, volume and the CSV via `service_id`
- `/status`: public status page (unauthenticated, no nav bar); shows status banner, per-service status list with uptime and maintenance, public incidents section, time-zone select and a 30 / 90 days uptime range select (`?days=30` in the page URL; default 90); reads from `/public/status` and `/public/uptime` API endpoints, refetching both every 60 seconds while the tab is visible and once when it becomes visible again (the Updated time follows the new `generated_at`; a failed refresh keeps the last data on screen); the public incidents section is fetched once
- `*` (unknown URLs): 'Page not found' message with a link back to incidents (inside the layout with the nav bar)

API endpoints (`api/src/app.ts`, handlers in `api/src/routes/`):

- `GET /health`: liveness check with version
- `GET /healthz`: health check; 200, or 503 when the database is unusable; every response (HEAD too) carries `Cache-Control: no-store`
- `GET /healthz/ping`: cheap liveness ping; 200 with plain-text `pong`; does not touch the database; exempt from rate limiting; every response (HEAD too) carries `Cache-Control: no-store`
- `GET /metrics`: `{uptime_seconds, services}`: `uptime_seconds` is whole seconds since the api process started; `services` is the per-service incident metrics (MTTA/MTTR) over `from`/`to` (default last 30 days), optionally for one `service_id` (404 `{error: "service <id> not found"}` when that service does not exist); `days` (1-90) sets the window length when `from` is absent, default 30; 400 when `days` is combined with `from`; responses carry `Cache-Control: no-store`, also on 400 and 404; every 200 logs one line `metrics.listed from=<iso> to=<iso> service_id=<id|-> days=<n|-> services=<n> ms=<whole ms>`
- Reports: `GET /reports/response-times`: MTTA/MTTR (median, p90) per service and team over `from`/`to` (`days` 1-90 sets the window length when `from` is absent, default 30; 400 on bad input), excluding maintenance time; excludes services whose name starts with `loadtest-` by default (case-sensitive prefix); `?include_loadtest=true` brings them back (only `true`/`false` accepted, else 400); always sends `Cache-Control: no-store`, also on 400
- `GET /reports/volume`: incident counts by severity per UTC Monday-start week, zero-filled (`from`, `to`, `days` 1-90 (window length when `from` is absent, default 30), `team`, `service_id`, `include_loadtest`; 400 on bad input or `from` after `to`); excludes `loadtest-` services by default, `?include_loadtest=true` keeps them; always sends `Cache-Control: no-store`, also on 400
- `GET /reports/incidents.csv`: CSV export of incidents created in `from`..`to` (ISO-8601 with offset, both required, max 366 days; optional `team`, `service_id`, repeatable `severity` (e.g. `severity=SEV1&severity=SEV2`; 400 on an unknown value), repeatable `tag` (e.g. `tag=database&tag=cache`; incidents carrying any of the tags, ORed, unlike `GET /incidents?tag=` which is AND; 400 on a malformed tag, an unknown well-formed tag gives the header row only), repeatable `status` (`triggered`, `acknowledged`, `resolved`, e.g. `status=triggered&status=acknowledged`; 400 on an unknown value), `include_loadtest`), ordered by `created_at` then `id`; excludes `loadtest-` services by default (case-sensitive prefix), `?include_loadtest=true` keeps them (only `true`/`false` accepted, else 400); always sends `Cache-Control: no-store`, also on 400
- `GET /reports/weekly`: combined response times, volume, current 30-day SLO budget per service and open action items (`from`, `to` default last 7 days, or `week=YYYY-Www` for one UTC ISO week, Monday to Sunday inclusive (400 if malformed or combined with `from`/`to`), `team`, `service_id` (positive integer, ANDed with `team`, limits every section, echoed in the response; 404 `service <id> not found` for an unknown id), `include_loadtest`; 400 on bad input or `from` after `to`); excludes `loadtest-` services by default from all sections, including `slo` and `action_items`; `?include_loadtest=true` keeps them; always sends `Cache-Control: no-store`, also on 400 and 404
- `POST /probes/results`: record a batch of 1-100 probe results (`probe`, `service_id`, `url`, `ok`, `status_code`, `latency_ms`, `error`, `checked_at`); 201 `{accepted}`, 400 on a bad body (including a `status_code` outside 100-599 (null allowed), a `latency_ms` above 600000, or a `url` over 2000 characters), or if any `checked_at` is more than 5 minutes after server time (whole batch rejected), 404 naming an unknown service id (nothing stored). No auth (private network); rows older than 7 days are deleted on insert
- `GET /probes`: latest result per (probe, service_id), ordered by `service_id` then `probe`, with `received_at` and `last_checked_at` (the newest check time); optional `?service_id=` returns one service's probes (400 on a non-positive-integer or repeated value, `[]` for an unknown service); optional `?ok=true|false` keeps only the latest results whose `ok` matches, applied after the latest-per-probe selection and combined with `service_id` (400 on any other or a repeated value); optional `?probe=<name>` keeps only the latest results of the probe with exactly that name (case-sensitive, untrimmed), combined with the other filters (400 on an empty or repeated value, `[]` when nothing matches); the 200 sends `X-Total-Count`, the number of rows returned (absent on 400); always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 400
- `GET /public/status`: unauthenticated derived service status and maintenance, omitting archived services (rate limited); a probe failing within the last 3 minutes makes a service `degraded`; optional `?service_id=` returns only that service (400 on a non-positive-integer or repeated value, `services: []` for an unknown service); responses carry `Cache-Control: no-store` and `Cross-Origin-Resource-Policy: same-origin`; sends a weak `ETag` over the `services` array only (not `generated_at`, which changes on every request) and answers a matching `If-None-Match` with 304 and no body (the 304 keeps `no-store` and `same-origin`)
- `GET /public/incidents`: unauthenticated list of incidents with at least one public update that are unresolved or were resolved in the last 90 days, newest first, with their public updates (optional `service_id` filter; optional `limit` 1-100 returns only the newest N, a bad value is a 400; rate limited; responses carry `Cache-Control: no-store`). The internal incident `title` is shown publicly by design, so write titles accordingly
- `GET /public/uptime`: unauthenticated daily uptime per service (archived services omitted) for the last 90 UTC days by default, oldest first; optional `?days=` (integer 1-90, else 400 `{error: "invalid request", issues}`) shortens the window and is echoed as `days` (rate limited; responses carry `Cache-Control: no-store` and a weak `ETag`; a matching `If-None-Match` gets a bodiless 304 that keeps both headers)
- `POST /services`: create a service (optional `priority`, integer 1-5, default 3, else 400 like `PATCH`; optional `escalation_timeout_minutes`, integer 1-1440, default 15, else 400 like `PATCH`; requires `Content-Type: application/json`, parameters like charset allowed; a missing or other type is 415 `{error: 'unsupported media type', detail}`, checked before the body is read; `name` max 100 and `owner_team` max 64 characters after trim, else 400; returns `slo_target`, always 99.9 at creation, and returns `escalation_timeout_minutes`, 15 unless given; the 201 sends `Location: /services/<id>`)
- `GET /services`: list services (each includes `escalation_timeout_minutes`); `?team=` lists only that `owner_team`; `?owner_team=` does the same but is trimmed and must be non-empty, else 400 (combines with `team`, both must match); `?q=` keeps services whose name contains the text (case-insensitive for ASCII, trimmed, `%` and `_` literal, blank ignored; combines with the other filters); `?priority=` keeps services with exactly that priority, one digit 1-5 (combines with the other filters; `X-Total-Count` counts the matches; an empty, non-integer, out-of-range, zero-padded or signed value such as `3.0`, `03` or `+3`, or a repeated `priority`, is 400 naming `priority`); archived services are hidden unless `?archived=true`, which returns archived and active together (every service carries `archived_at`, null or an ISO timestamp); `?archived=` must be exactly `true` or `false`, anything else (`yes`, `1`, `True`, empty) is 400 `{error: "invalid request", issues}` naming `archived`; sets `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on every response (200, 304, 400); a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 400); `?limit=` (integer 1-100) caps the count and `?offset=` (0-10000) skips that many first, offset before limit, else 400 naming the key (a repeated `limit` or `offset` is a 400 `<name> must not be repeated`; other unknown keys are ignored); sets `X-Total-Count` to the number of matching services before paging, on 200 and 304, absent on 400
- `GET /services/:id`: get a service (includes `escalation_timeout_minutes`)
- `GET /services/:id/incidents`: the service's incidents, newest first, as a bare array with `tags`; `?status=triggered|acknowledged|resolved` keeps one status (400 naming `status` on any other value); `?severity=SEV1|SEV2|SEV3|SEV4` is repeatable, values are OR-ed and AND-ed with `status` (400 naming `severity` on an empty or unknown value, not case-folded); `?limit=` (integer 1-100, applied after the filters; 400 naming `limit` on an empty, non-integer or out-of-range value) keeps only the newest N, and without it the list is unlimited; `?offset=` (0-10000) skips that many incidents after ordering and before `limit`, else 400 naming the bounds; the 200 sends `X-Total-Count`, the number of matching incidents before `limit` and `offset` (absent on 400 and 404); 404 if the service is unknown (checked first); every response (200, 400, 404) sends `Cache-Control: no-store`; does not hide old resolved incidents
- `GET /services/:id/stats`: open incidents by severity (all four, zero-filled), incidents created in the last 7 and 30 days, `resolved` (`last_7_days`, `last_30_days`: incidents whose `resolved_at` falls in each window, inclusive like `created`), and the last resolved incident (`id`, `resolved_at`, or `null`), and `last_incident_at`, the `created_at` of the service's newest incident of any status (or `null`); 404 if the service is unknown; every response carries `Cache-Control: no-store`
- `PATCH /services/:id`: update a service (requires `Content-Type: application/json`, parameters like charset allowed; a missing or other type is 415 `{error: 'unsupported media type', detail}`, checked before the body is read; also before the 404 for an unknown id; name max 100, owner team max 64 characters after trim, else 400; existing longer values stay until changed; priority, `escalation_timeout_minutes`: integer 1-1440 minutes, default 15, `slo_target`: number 90-99.999, default 99.9; all service responses include `slo_target`)
- `POST /services/:id/archive`: archive a service (sets `archived_at`; idempotent, 200 if already archived; 404 if unknown). Archived services keep their history and get 409 on new incidents
- `POST /services/:id/unarchive`: unarchive a service (clears `archived_at`; idempotent, 200; 404 if unknown)
- `DELETE /services/:id`: delete a service. 409 if it has incidents: the body is `{error, incident_count, archive_url}`, where `error` starts with `service has incidents` and suggests archiving, `incident_count` is the number of incidents and `archive_url` is `/services/:id/archive`
- `PUT /services/:id/rotation`: replace the service's on-call rotation (people, handover weekday, optional start date; person name max 100, email max 254 characters after trim, else 400 naming the field)
- `GET /services/:id/rotation`: get the service's on-call rotation; always sends `Cache-Control: no-store`, also on 404
- `DELETE /services/:id/rotation`: remove the service's own rotation (204; 404 if the service is unknown or has no rotation); incidents then fall back to the team rotation
- `GET /services/:id/on-call`: who is on call now for the service, with shift start and end (404 if the service is unknown, has no rotation, or the rotation has not started); always sends `Cache-Control: no-store`, also on 404
- `POST /services/:id/maintenance`: schedule a maintenance window (requires `Content-Type: application/json` (parameters like charset allowed); a missing or other type is 415 `{error: 'unsupported media type', detail}`, checked after the 404 and before the body is parsed; title max 120 characters after trim, optional description, `starts_at`, `ends_at`; 400 naming `title` and the limit if the title is longer, 400 if it starts in the past or is longer than 7 days, 409 if it overlaps another non-canceled window: `{error, conflicting_window_id, conflicting_starts_at, conflicting_ends_at}`; 409 `{error: 'service <id> is archived'}` for an archived service, checked after the 404 and before the 415 and body validation; the 201 sends `Location: /maintenance/<id>`, none on error responses)
- `GET /services/:id/maintenance`: list a service's maintenance windows (filter `state`: scheduled, active, completed, canceled; filter `since`: an ISO-8601 time with a UTC offset, returns windows created at or after it, 400 naming `since` otherwise; optional `order` (`asc` or `desc`) sorts by creation time, `created_at` then `id` in the same direction (default: `starts_at`, then id; 400 naming `order` otherwise); optional `limit` 1..100 caps the count, applied after the filters, else 400 naming the bounds; optional `offset` 0..10000 (default 0) skips that many windows after ordering and before `limit`, else 400 naming the bounds; any other query parameter is a 400 naming it, and so is any query parameter given more than once (`<name> must not be repeated`); sets `X-Total-Count` to the number of matching windows before `offset` and `limit`, on 200 and 304, absent on 400 and 404; always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 304, 400 and 404; sends `Vary: Accept-Encoding` on 200 and 304; sets `X-Frame-Options: DENY` on every response (200, 304, 400, 404); sets `Referrer-Policy: no-referrer` on every response (200, 304, 400, 404); sets `Cross-Origin-Resource-Policy: same-origin` on every response (200, 304, 400, 404); echoes the request's `X-Request-Id` (1..128 printable ASCII, otherwise none is sent), also on 304, 400 and 404; sends a weak `ETag` of the body and answers 304 with no body when `If-None-Match` matches; `state` is computed from the clock, so the ETag also changes when a window moves between states)
- `GET /maintenance`: list maintenance windows across services (filters `state`, `service_id`, `q` (title contains the text, case-insensitive literal substring, so `%` and `_` match themselves; trimmed, 1..120 characters, else 400 naming `q`; combines with the other filters, and `X-Total-Count` counts only the matches), `since`: an ISO-8601 time with a UTC offset, e.g. `2026-06-01T12:00:00Z` (encode `+` as `%2B`), returns windows created at or after it, 400 naming `since` otherwise; optional `order` (`asc` or `desc`) sorts by creation time, `created_at` then `id` in the same direction (default: `starts_at`, then id; 400 naming `order` otherwise); optional `limit` 1..100 caps the count, applied after the filters, else 400 naming the bounds; optional `offset` 0..10000 (default 0) skips that many windows after ordering and before `limit`, else 400 naming the bounds; any other query parameter is a 400 naming it, and so is any query parameter given more than once (`<name> must not be repeated`); always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY` (also on 304 and 400); sends `Vary: Accept-Encoding` on 200 and 304; echoes the request's `X-Request-Id` (1..128 printable ASCII, otherwise none is sent), also on 304 and 400; sets `X-Total-Count` to the number of matching windows before `offset` and `limit` (absent on 304 and 400); sends a weak `ETag` of the body and answers 304 with no body when `If-None-Match` matches)
- `GET /maintenance/overlaps?from=&to=&service_id=`: non-canceled windows across all services (or only `service_id`, a positive integer, else 400 naming the field; an unknown id gives `[]`) overlapping the half-open range `[from, to)` (ISO-8601 timestamps, both required, `to` after `from`, else 400 naming the field), ordered by `starts_at`, then id; a 200 sends `X-Total-Count`, the number of overlapping windows (absent on 400); always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (also on 400)
- `GET /maintenance/:id`: get a maintenance window; always sends `X-Content-Type-Options: nosniff`, also on 404; a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 404)
- `PATCH /maintenance/:id`: edit a window (requires `Content-Type: application/json` (parameters like charset allowed); a missing or other type is 415 `{error: 'unsupported media type', detail}`, checked after the 404 and before the body is parsed; title max 120 characters after trim, 400 naming `title` and the limit otherwise; scheduled: any field; active: title, description, ends_at; completed or canceled: 409; 409 on overlap with another window has the same body as on create)
- `POST /maintenance/:id/cancel`: cancel a scheduled or active window (409 if already canceled or completed)
- `POST /webhooks`: create a webhook subscription (`url`, `event_types`, optional `service_id`, `description`, `secret` of 16 to 256 characters; a secret is generated if omitted and returned only in this response; 409 `subscription already exists` with the existing `id` if another subscription has the same `url` and `service_id`, compared exactly, a null `service_id` matching null); the 201 sends `Location: /webhooks/<id>`, none on error responses
- `GET /webhooks`: list subscriptions (filters `service_id`, `paused`, `event_type`: subscriptions whose `event_types` include it; 400 for an unknown, empty, repeated or `webhook.ping` value; `q`: trimmed, case-insensitive substring of the description, 400 if blank or repeated); the secret is never shown, only `secret_set`; a 200 sets `X-Total-Count`, the number of subscriptions matching the filters (the list is unpaged), absent on 400; every response, errors included, carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`
- `GET /webhooks/:id`: get a subscription; every response, errors included, carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`
- `PATCH /webhooks/:id`: edit `url`, `description`, `event_types`, `service_id`, `paused` or rotate `secret` (16 to 256 characters; the new secret is returned once); 409 `subscription already exists` with the other row's `id` if the resulting `url` and `service_id` match another subscription (checked only when `url` or `service_id` is sent, so an unchanged pair never conflicts with itself)
- `DELETE /webhooks/:id`: delete a subscription (204)
- `POST /webhooks/:id/pause`, `POST /webhooks/:id/resume`: pause or resume a subscription (idempotent)
- `GET /webhooks/:id/deliveries`: delivery log, newest first by default (`order` `asc` or `desc`, default `desc`, sorts by creation order (delivery id); 400 on any other value; `before` stays an `id <` filter in both orders; filters `status`, `event_type`, `since` (ISO-8601 time with an offset, e.g. `2026-06-15T12:00:00Z`; encode `+` as `%2B`; deliveries created at or after it, inclusive; 400 if not an ISO time), `until` (same format as `since`; deliveries created at or before it, inclusive; may be used without `since`, equal to `since` gives that single instant, 400 naming `until` if before `since`), `limit` default 50 max 200, `before` delivery-id cursor: pass the last item's `id`, `offset` 0..10000 default 0: skips that many deliveries after ordering and `before`, 400 naming the bounds outside it, does not change `X-Total-Count`); each item has `event: {id, type, created_at}` and `attempts` oldest first; no secrets or response bodies; a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 400 or 404); 200 and 304 set `X-Total-Count`: the number of the webhook's deliveries matching the filters before `limit` and `before`; absent on 400/404; any other query parameter is a 400 naming it; every response (200, 304, 400, 404) carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: no-store` and `Vary: Accept-Encoding`; also echoes the request's `X-Request-Id` (1..128 printable ASCII, otherwise none is sent) on every status, 304, 400 and 404 included; a 200 logs one info line `webhook.deliveries_list webhook_id=… count=… total=… ms=<n>`, where `ms` is the whole-number milliseconds taken to answer (not logged on 304, 400 or 404)
- `GET /webhooks/:id/deliveries/:deliveryId`: one delivery (404 if it belongs to another subscription); unlike the list it adds `event.payload`, the stored event payload as parsed JSON (the raw string if it is not valid JSON); a 200 logs one info line `webhook.delivery_fetched webhook_id=… delivery_id=… event_id=…`; every response (200, 404) carries `Cache-Control: no-store`
- `POST /webhooks/:id/deliveries/:deliveryId/redeliver`: take over the oldest pending delivery of the same event and subscription and make it due now (200), otherwise create a new pending delivery due now (201); 409 if the subscription is paused
- `POST /webhooks/:id/ping`: send a test ping: records a `webhook.ping` event and one delivery for this subscription only (event types and service filter ignored, works while paused), sends it once inline with no retries and returns `{delivery, attempt}` (`attempt` has `status_code`, `duration_ms`, `error`); a failure leaves the delivery `failed` (still 200). 404 if the subscription is unknown
- `POST /teams/:team/channels`: create a notification channel for a team (`kind` `email` with `address`, or `slack` with `webhook_url`; optional `name`, trimmed, max 64 characters; 400 if supplied but blank or too long); `:team` is the URL-encoded `owner_team` name, 404 if no service has it, 409 if the team already has a channel with the same name (case-insensitive, trimmed; omitted names are exempt); the body must be sent as `application/json` (a missing or other Content-Type is 415, checked before the 404 and 400). The Slack URL is stored encrypted and never returned, only `webhook_url_set`. The 201 sends `Location: /teams/<team>/channels/<id>` (a relative path, team URL-encoded; none on an error response). Every channel response (create, list, get, patch) carries `created_at` and `updated_at`
- `GET /teams/:team/channels`: list a team's channels, ordered by id (404 `team <name> not found` if no service has the team, same rule as create, checked after query validation so a 400 wins; a known team with no channels is 200 `[]`; optional `kind=email|slack` filter, 400 otherwise; optional `limit` 1..100 caps the count, applied after the filter, 400 naming the bounds otherwise; optional `offset` 0..10000 (default 0) skips that many channels after the filters and ordering, before `limit`, 400 naming the bounds otherwise; optional `since` ISO-8601 timestamp with an offset returns only channels created at or after it, inclusive, 400 naming `since` otherwise; optional `q` keeps channels whose name contains the text (trimmed, case-insensitive for ASCII, `%` and `_` literal, 1..64 characters, 400 naming `q` if blank or longer; combines with the other filters; the text is never logged, the `channels.list` line carries `q_len=<n>`); any query parameter sent more than once, known or not, is a 400 naming it; any unknown query parameter is a 400 whose `unrecognized_keys` issue names it); a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, comma list or `*`) gets 304 with no body; always sends `X-Content-Type-Options: nosniff`, also on 304 and 400; always sends `Vary: Accept-Encoding`, also on 304 and 400; always sends `Cross-Origin-Resource-Policy: same-origin`, also on 304 and 400; always sends `Referrer-Policy: no-referrer`, also on 304 and 400; a 200 and a 304 carry `Content-Language: en` (absent on a 400 and a 404); a 200 and a 304 set `X-Total-Count` to the number of channels matching `kind`, `since` and `q`, before `limit` and `offset` (`0` when nothing matches, absent on 400 and 404); echoes the request's `X-Request-Id` (1..128 printable ASCII, otherwise none is sent), also on 304 and 400; every response, including 304 and 400, also carries `Cache-Control: no-store`; every successful list logs one info line `channels.list team=<t> ... count=<n> total=<n> ms=<whole ms>` with the number of channels returned, the total matching before `limit` and `offset`, and the request duration as `ms=<whole ms>` (last on the line)
- `GET /teams/:team/channels/:channelId`: get a channel; every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`
- `PATCH /teams/:team/channels/:channelId`: edit `name` (trimmed, 1-64 characters, same rule as create; 400 if blank or too long, so a name cannot be cleared), `address` (email) or `webhook_url` (slack); `kind` cannot change; 409 `channel name already in use` if another channel in the team has the name (same case-insensitive, trimmed rule as create; a channel can keep its own name)
- `DELETE /teams/:team/channels/:channelId`: delete a channel (204)

Webhook events: `recordEvent` (`api/src/webhook-events.ts`) stores an event in `webhook_events` and, in the same transaction, one pending row in `webhook_deliveries` per matching subscription (not paused, type listed, service filter null or equal). `webhook.ping` is never matched. `budget.alert` is recorded (same transaction as the alert insert) when a budget alert opens, from the worker and from SLO reads alike; resolving an alert emits nothing. Incident create, acknowledge, resolve and reopen record `incident.created`, `incident.acknowledged`, `incident.resolved` and `incident.reopened` in the same transaction as the change. The escalation path records `incident.escalated` (the incident after reassignment plus `escalation {from_name, to_name}`) in the same transaction as the escalation. Nothing is sent yet and there is no worker; there are no new endpoints or env vars.
- `GET /services/:id/slo`: SLO report for a service over the last 30 days (availability, error budget, 1h and 6h burn rate, and `alert`: the open budget alert or `null`; sends a weak `ETag` and answers a matching `If-None-Match` with an empty 304; 404 if the service is unknown; always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`, also on 404)
- `GET /services/:id/alerts`: the service's budget alerts, newest first by default, open and resolved; optional `order=asc|desc` sorts by creation time (400 on any other value); optional `since` (inclusive ISO-8601 with an offset, encode `+` as `%2B`) returns only alerts triggered at or after it, 400 on a value that is not an ISO time; optional `limit` (integer 1..100, applied after `order`) caps how many alerts are returned, 400 `invalid request` with "limit must be between 1 and 100" when out of range or not an integer; optional `offset` (integer 0..10000, default 0, applied after `since` and `order`, before `limit`) skips that many alerts, 400 `invalid request` with "offset must be between 0 and 10000" otherwise; any other query parameter is a 400 `invalid request` naming it, and so is any query parameter given more than once (`<name> must not be repeated`); a 200 sets `X-Total-Count` to the number of alerts matching `since`, before `limit` and `offset` (the number returned when both are absent), absent on 400 and 404; a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets a 304 with no body, with the same `ETag` and `X-Total-Count`; 404 if the service is unknown; always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer` and `Vary: Accept-Encoding` (also on 400 and 404); echoes the request's `X-Request-Id` header (1-128 printable ASCII characters) on 200, 304, 400 and 404, and sends none when it is absent or invalid
- `GET /slo`: the SLO report of every non-archived service (archived services are left out and not counted in `X-Total-Count`; no opt-in), sorted by service name (case-insensitive, ties by id); optional `limit` (integer 1-100) returns only the first N; optional `offset` (integer 0-10000, default 0) skips that many services after ordering and before `limit` (400 naming the bounds otherwise); optional `order` (`asc` or `desc`, case-sensitive) sorts by creation time instead (service id, oldest first for `asc`), and `limit` then applies to that order; 400 if `order` is any other value or if `limit` is not an integer between 1 and 100, or if the request carries any other query parameter (the `invalid request` issue names it), and so is any parameter given more than once (`<name> must not be repeated`); optional `team` (exact, case-sensitive match on the service's owner team; empty is a 400) returns only that team's services, and `X-Total-Count` counts only them (an unknown team gives `[]` and `0`); without it all services are returned; optional `alerting=true` returns only services with an open budget alert (any other value, `false` and empty included, is a 400), combined with `team` by AND, and `X-Total-Count` counts only them; always sends `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin` (also on 400 and 304), `X-Frame-Options: DENY` (also on 400 and 304), `Cache-Control: no-store` and `Vary: Accept-Encoding` (also on 400 and 304); a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 400); `X-Total-Count` is set on a 200 and a 304 to the number of SLO targets (services, after `team` and `alerting`) before `limit` and `offset`, absent on 400; echoes the request's `X-Request-Id` header (1-128 printable ASCII characters) on 200, 304 and 400, and sends none when it is absent or invalid
- `POST /incidents`: create an incident (requires `Content-Type: application/json`, parameters like charset allowed; a missing or other type is 415 `{error: 'unsupported media type', detail}`, checked before the body is read; `title` is trimmed, 1–200 characters; longer is 400 `invalid request` naming `title`; an unknown `service_id` is 400 `invalid request` with an issue on `service_id`); unless a `responder` is given (`assignee` is a deprecated alias, accepted for one release; either is at most 100 characters after trimming, else 400), it is assigned to the service's current on-call person (falling back to the team rotation); optional `tags` (same rules as `PUT /incidents/:id/tags`: each trimmed, lower-case, 1-40 chars of `[a-z0-9:_-]`, at most 10 after duplicates collapse; any bad tag is a 400 naming `tags` and no incident is created; a non-empty list adds one timeline note `tags: a, b` and the 201 carries the sorted `tags`); optional `force_severity` (boolean, default false): while the service is in an active maintenance window, SEV1/SEV2 are stored as SEV3 unless `force_severity` is true, the response carries `severity_capped_from` (the requested severity, else null) and a timeline note is added; the 201 carries `Location: /incidents/<id>` (a relative path; none on a 400 or 429)
- `GET /incidents`: list incidents; any query parameter not listed here is a 400 (`invalid request`, an `unrecognized_keys` issue naming it) (filters include status, repeatable `severity` (any of the listed values; any invalid value is a 400; send every value with each page), owner, `responder` (exact, case-insensitive) and `unassigned=true`; `assignee` is a deprecated alias of `responder` for one release, 400 if both differ; the last two cannot be combined, 400; repeatable `tag`, an incident must carry every listed tag, trimmed, no case folding, an unknown or malformed tag gives `[]`; `created_after` / `created_before`, inclusive ISO-8601 with an offset (encode `+` as `%2B`), 400 naming the field on a bad value or when after > before; `since`, an inclusive ISO-8601 lower bound with an offset (encode `+` as `%2B`) ANDed with `created_after` so the later bound wins, 400 naming `since` on a bad, offset-less, empty or repeated value or when it is after `created_before`); `q`, a trimmed, case-insensitive (ASCII) substring of the title where `%` and `_` are literal, combined with the other filters, 400 naming `q` when blank, empty, repeated or longer than 200 characters); `watcher`, an email, trimmed and matched case-insensitively and exactly against the incident's watchers, combined with the other filters (an unknown or malformed address gives `[]`; 400 naming `watcher` when blank, empty, repeated or longer than 254 characters; send it with every page); optional `order=asc|desc` (default `desc`) sorts on `created_at`, ties by `id` in the same direction, 400 naming `order` on any other value or a repeat; the cursor does not embed `order`, so send it with every page); each incident carries `tags` (sorted, `[]` when none). Paging: `?paged=true` returns `{items, next_cursor}` in the same order (`created_at` desc, `id` desc by default, or per `order`); `limit` 1-200 (default 100; above 200 is a 400 naming the maximum) and an opaque `cursor` (the previous `next_cursor`; send the same filters with every page) are read only with `paged=true`, and a bad `limit` or `cursor` is a 400. `next_cursor` is `null` on the last page. Without `paged=true` the bare array is returned, `cursor` is ignored, and an optional `limit` (integer 1-100) returns only the first N after filtering and ordering (the newest N by default) (400 naming the bounds 1 and 100 otherwise; without it all incidents are returned); optional `offset` (integer 0-10000, default 0) skips that many incidents after filtering, the cursor and ordering, before `limit`, in both shapes (not in the cursor, so send it with every page; anything else is a 400 naming the bounds 0 and 10000); that shape is deprecated and goes in the next release. By default the list hides incidents resolved more than 30 days ago (`resolved_at` older than 30 days on the injected clock; unresolved and reopened incidents are never hidden); `include_old=true` lists them too (any other value is a 400). Applies to the bare array and to paging; detail, export, reports and public routes are unchanged. Always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY` (all also on 304 and 400), and `Vary: Accept-Encoding` on 200, 304 and 400. Echoes the request's `X-Request-Id` header (1..128 printable ASCII characters), with or without `paged=true`, also on 304 and 400; none is sent when it is absent or invalid. A 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 400). A 200 and a 304 set `X-Total-Count` to the number of incidents matching the filters (including the default hide of incidents resolved more than 30 days ago) before `limit`, `offset` and `cursor`, so it is the same on every page, with or without `paged=true` (absent on a 400).
- `GET /tags`: every tag attached to an incident, as a bare array `[{tag, count}]` sorted by tag (`[]` when none); optional `?sort=name|count` (default `name`) orders by tag, or by count, most used first, ties by tag; any other, empty or repeated value is a 400 naming `sort`, checked before the `If-None-Match` match; optional `?q=` keeps only tags starting with it (trimmed, case-insensitive, `%` and `_` literal; a blank `q` is ignored; counts and order unchanged; a repeated `q` is a 400 naming `q`); counts include incidents of any status, including those the default `GET /incidents` list hides as resolved more than 30 days ago, so a count can exceed what `?tag=` returns without `include_old=true`; the 200 sends `X-Total-Count`, the number of tags returned (after `?q=`; absent on 400); always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `Vary: Accept-Encoding`, and echoes `X-Request-Id`; no ETag
- `GET /incidents/:id`: get an incident, with its sorted `tags` and `watchers` (emails, sorted case-insensitively; `[]` when none; the list endpoint does not carry watchers), `service_name` (the incident's service name, always present, archived services included) and `escalationCount` (number of escalations for the incident; `service_name` and `escalationCount` are also on the other single-incident routes, not on the list, export or webhooks) and `postmortem_id` (the id of the incident's postmortem, `null` when there is none; only on this route). A 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 404). Always sends `Cache-Control: no-store`, also on 304 and 404 (including a non-numeric id); a 304 logs one info line `incident.not_modified id=<id>`
- `GET /incidents/:id/export`: export one incident with its sorted `tags` and `watchers` (top-level, `[]` when none; `- Tags:` and `- Watchers:` lines in `md`, `—` when none), timeline, public updates (`public_updates`, oldest first, `[]` when none), escalations (`escalations`, oldest first, `[]` when none, each with `from_name`, `to_name`, `to_email`, `created_at`; an `## Escalations` section in `md`), postmortem and action items; optional `format=json|md` (default `json`; any other or repeated value is a 400 `invalid request`, an unknown id is a 404 first). Always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (both also on 400 and 404, and on the `md` format). A 200 also sends `Content-Disposition: attachment; filename="incident-<id>.<format>"` (`.json` or `.md`; not on 400 or 404)
- `PATCH /incidents/:id`: update an incident; body fields (all optional, at least one required, else 400 `invalid request`): `title` (trimmed, 1-200), `severity` (SEV1-SEV4), `responder` (trimmed, 1-100, or `null` to unassign); `assignee` is a deprecated alias of `responder`, accepted for one release, 400 `responder and assignee must match` if both are sent and differ (using it logs `deprecated field assignee used`); any other key, including `status`, `id` and the timestamps (`created_at`, `acknowledged_at`, `resolved_at`), is a 400 `invalid request` with an `unrecognized_keys` issue, since status changes go through acknowledge, resolve and reopen; 404 for an unknown id; a `title` longer than 200 characters after trim is a 400 `invalid request` (`POST /incidents` has the same cap); changing `severity` adds a timeline note `Severity changed from X to Y`, authored by the optional `X-Tidepool-User` header
- `PATCH /incidents/:id/owner`: set the incident owner; body `{name, email}` (both required, each trimmed; `name` must be non-empty, `email` must be valid; any other key or missing field is a 400 `invalid request`), or JSON `null` to clear the owner; returns the incident (404 for an unknown id); a change adds a `note` timeline entry (`Owner set to`, `Owner changed from … to …` or `Owner cleared (was …)`), none when the owner is unchanged (email compared case-insensitively) or already clear
- `PUT /incidents/:id/watchers`: replace the incident's watchers; body `{watchers: [...]}`, each a trimmed valid email (max 254 chars), duplicates collapse case-insensitively (first spelling wins), at most 20 after that, `[]` clears; returns the incident with `watchers`; 400 naming `watchers` on a bad body, 404 for an unknown id. Watchers are stored only, never notified. When the list gains or loses an address, a timeline note `watchers: added a@x.io, b@x.io; removed c@x.io` is added (sorted, a clause omitted when empty); no note when the list is unchanged or only the case of an address changes
- `PUT /incidents/:id/tags`: replace the incident's tags; body `{tags: [...]}`, each tag trimmed, lower-case, 1-40 chars of `[a-z0-9:_-]` (uppercase is rejected), at most 10 after duplicates collapse; returns the incident with sorted `tags`; 400 naming `tags` on a bad body, 404 for an unknown id; a timeline note `tags: a, b` is added only when the set changes. The other incident routes (create, update, owner, acknowledge, resolve) also return `tags`
- `PATCH /incidents/:id/tags`: add and remove tags without touching the rest, in one transaction; body `{add?: [...], remove?: [...]}`, tags validated like `PUT`, each list deduplicated, at least one tag overall, a tag in both lists is a 400; adding a present tag or removing an absent one is a no-op; at most 10 tags in the resulting set (400 `at most 10 tags` otherwise); returns the incident with sorted `tags`; 400 on a bad body, 404 for an unknown id; the `tags: a, b` timeline note is added only when the set changes
- `POST /incidents/:id/acknowledge`: acknowledge an incident; optional body `{note}`, 1-1000 characters after trimming, added to the timeline after the status_change (the web incident page sends it from an optional "Note (optional)" field next to Acknowledge); acknowledge, resolve and reopen answer 400 naming `X-Tidepool-User` when that header (trimmed) is longer than 100 characters, checked before the 409 state check
- `POST /incidents/:id/resolve`: resolve an incident; optional body `{note}`, 1-1000 characters after trimming, added to the timeline after the status_change, authored like the status_change (400 on an empty, over-long or non-string note, an unknown key or malformed JSON, checked before the 409 state check; a missing or empty body is fine)
- `POST /incidents/:id/reopen`: reopen a resolved incident (back to triggered; clears resolved_at, resolved_by, acknowledged_at and acknowledged_by; 409 unless resolved; optional body `{note}`, 1-1000 characters after trimming, added to the timeline after the status_change, authored like the transition; any other body is a 400, checked before the 409). Records `incident.reopened`, which existing subscriptions must opt into via `PATCH /webhooks/:id`
- `POST /incidents/:id/timeline`: add a timeline entry; `body` is trimmed, 1-2000 chars (longer is 400 `invalid request` naming `body`); optional `author` is trimmed, 1-100 chars (longer is 400 `invalid request` naming `author`); a missing `author` defaults to the trimmed `X-Tidepool-User` header (an `author` in the body wins; a blank header counts as absent; a header over 100 characters is a 400 naming `X-Tidepool-User`, even when the body has an author); the body must be sent as `application/json` (a missing or other Content-Type is 415, checked after the 404 for an unknown id); the 201 sends `Location: /incidents/<id>/timeline` (the timeline the note joined; a note has no URL of its own), none on error responses
- `GET /incidents/:id/timeline`: list timeline entries, by default in id order; optional `order=asc|desc` sorts on creation time (`created_at`, ties by id in the same direction; case-sensitive, a repeated `order` is rejected); optional `since` (ISO-8601 time with an offset, e.g. `2026-06-15T12:00:00Z`; encode `+` as `%2B`) returns only entries created at or after it (inclusive, applied before `limit`; a bad, offset-less or repeated value is a 400 naming `since`); optional `limit` (integer 1-100) returns only the first N entries in that order, and without it all entries are returned; a bad `order`, a bad `since` or a `limit` outside 1-100, non-integer, empty or repeated is a 400 `invalid request` whose `issues` name it (the `limit` message names the bounds); any other query key (even empty or repeated) is a 400 whose `issues` name it; an unknown id is a 404 first; a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body (never on a 400 or 404); a 200 and a 304 carry an `X-Total-Count` header with the number of entries after `since` and before `limit` (absent on a 400 or 404), and `Content-Language: en` (also absent on a 400 or 404); always sends `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` (also on 304, 400 and 404; not on `POST`; ETag revalidation still works); echoes the request's `X-Request-Id` header (1-128 printable ASCII characters) on every response, errors and 304 included, and sends none when it is absent or invalid; also always sends `Vary: Accept-Encoding` (on 200, 304, 400 and 404); each 200 logs one info line `incident.timeline_list incident_id=<id> count=<n> ms=<n>` with the number of entries returned (after `since` and `limit`) and `ms`, the whole-number milliseconds taken to answer, and none on 304, 400 or 404
- `POST /incidents/:id/public-updates`: post a public update (`status` investigating|identified|monitoring|resolved, `message` 1-280 chars); the body must be sent as `application/json` (a missing or other Content-Type is 415, checked after the 404 for an unknown id); 201, separate from the internal timeline; the 201 sends `Location: /incidents/<id>/public-updates` (the list, since an update has no URL of its own; a relative path; none on an error response)
- `GET /incidents/:id/public-updates`: list the incident's public updates, newest first by default (`?order=asc|desc` on creation time, ties by id in the same direction), with an `X-Total-Count` response header (the number of updates before any paging) (the public status feed `updates` stays oldest first); takes `order`, `limit` (integer 1..100, caps the count after ordering, so the newest N by default; outside 1..100 is a 400 naming the bounds) and `since` (ISO 8601 time with an offset, e.g. `2026-12-01T00:00:00Z`; only updates created at or after it; anything else is a 400); `X-Total-Count` is the number of updates matching `since`, before `limit`; any other value or key (even empty or repeated) is a 400 `invalid request` whose `issues` name it, and an unknown id is a 404 first; sends a weak `ETag` and answers a matching `If-None-Match` with 304 and no body; always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Vary: Accept-Encoding` (all also on 304, 400 and 404; not on `POST`)
- `GET /incidents/:id/escalations`: list the incident's escalations, oldest first by default; optional `order=asc|desc` (default `asc`; `desc` is newest first, by id; any other, empty or repeated value is a 400 `invalid request` naming `order`, an unknown id is a 404 first and logs `incident.escalations_rejected incident_id=… reason=bad_order`); a 200 sets `X-Total-Count` to the number of escalations, whichever order (absent on 404) and logs `incident.escalations_list incident_id=… order=… count=…`; always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY` (all also on 404, including a non-numeric id)
- `POST /incidents/:id/postmortem`: create a postmortem with a drafted timeline (resolved SEV1/SEV2 only); the 201 sends `Location: /postmortems/<id>`, none on error responses
- `GET /incidents/:id/postmortem`: get the incident's postmortem with its `action_items` (same as `GET /postmortems/:id`, without `open_action_items`); always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (both also on 404)
- `GET /postmortems`: list postmortems newest first (`created_at`, then id, descending), as a bare array without `action_items`. Filters: `state=draft|in_review|published`, `service_id` (via the incident), `incident_id`, `team` (trimmed, exact, case-sensitive owner team of the incident's service, ANDed with the other filters; an unknown team is 200 `[]`; 400 when blank); optional `q` (trimmed, 1..200 characters) keeps postmortems whose summary contains it, case-insensitively for ASCII letters, with `%` and `_` literal, ANDed with the other filters and counted by `X-Total-Count`; 400 when blank, over-long or repeated; optional `order` (`asc` or `desc`, case-sensitive) sorts by `created_at` then `id` in that direction (default `desc`, newest first; any other value is a 400 naming `order`); optional `since` (ISO-8601 time with an offset, e.g. `2026-06-15T12:00:00Z`; encode `+` as `%2B`) returns only postmortems created at or after it (inclusive, applied before `limit`; any other value is a 400 naming `since`); optional `limit` (integer 1..100) returns only the first N after filtering, in the chosen order, and without it all are returned; optional `offset` (integer 0..10000, default 0) skips that many postmortems after filtering and ordering, before `limit`; 400 `offset must be between 0 and 10000` otherwise; 400 on invalid values (for `limit`, a message naming the 1..100 bounds), `[]` for an unknown service or incident; any other query parameter is a 400 naming it, and so is any parameter sent more than once (`<name> must not be repeated`); a 200 carries a weak `ETag` computed from the body, and a request whose `If-None-Match` matches it (weak comparison, a list or `*`) gets 304 with no body and the `ETag` (400 never carries one); sets `X-Total-Count`: the number of matching postmortems after `since` and the other filters and before `offset` and `limit`, on 200 and 304, absent on 400; always sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (both also on 304 and 400); sends `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer` and `Vary: Accept-Encoding` on 200, 304 and 400; echoes the request's `X-Request-Id` header (1-128 printable ASCII characters) on 200, 304 and 400, and sends none when it is absent or invalid
- `GET /postmortems/:id`: get a postmortem with its `action_items` and `open_action_items`, the number of those with status `open`; always sends `Cache-Control: no-store` (also on 404); the response (action items included) carries a weak `ETag` computed from the body, and a request whose `If-None-Match` matches it (weak comparison, a list or `*`) gets 304 with no body and the `ETag`; 404 never carries one
- `PATCH /postmortems/:id`: edit summary (trimmed of leading and trailing whitespace; a summary empty after trimming is 400; max 10000 characters, else 400), impact or root_cause (each max 10000 characters, counted untrimmed, else 400) or timeline (draft or in_review only; 409 once published)
- `POST /postmortems/:id/submit`: draft to in_review (summary, impact and root_cause required, else 400)
- `POST /postmortems/:id/return`: in_review back to draft
- `POST /postmortems/:id/publish`: in_review to published, sets `published_at` (same required fields; published is read-only)
- `POST /postmortems/:id/action-items`: add an action item (title, owner_email (max 254 chars after trimming), due_date); allowed in any postmortem state; the body must be sent as `application/json` (a missing or other Content-Type is 415, checked after the 404 for an unknown id); the 201 sends `Location: /action-items/<id>`, none on error responses
- `GET /postmortems/:id/action-items`: list action items ordered by due date, then id. Optional `since` (ISO-8601 with an offset, encode `+` as `%2B`): only items created at or after it (inclusive); 400 naming `since` on any other value. Optional `order` (`asc` or `desc`) sorts by creation time, then id, in that direction instead of the default; 400 naming `order` on any other value. Optional `limit` (integer 1..100) returns only the first N (after `since`, in the chosen order and `offset`); without it all are returned; 400 when outside 1..100 or not an integer. Optional `status` (`open` or `done`): only items with that status (applied with `since`, before `offset` and `limit`); 400 on any other value, including an empty or repeated one. Optional `offset` (integer 0..10000, default 0) skips that many items after `since` and ordering, before `limit`; 400 `offset must be between 0 and 10000` otherwise. Any other query parameter is a 400 naming it. The response carries a weak `ETag` computed from the body; a request whose `If-None-Match` matches it (weak comparison, a list or `*`) gets 304 with no body and the `ETag`. 400 and 404 never carry one. Sets `X-Total-Count`: the number of items after `since` and `status` and before `offset` and `limit`, on 200 and 304, absent on 400/404. Sends `Content-Language: en` on 200 and 304, absent on 400/404. Always sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Vary: Accept-Encoding` (all also on 304, 400 and 404). Echoes the request's `X-Request-Id` header (1-128 printable ASCII characters) on every response (200, 304, 400, 404); none is sent when it is absent or invalid
- `GET /action-items`: list action items across all postmortems and services, ordered by due date, then id. Filters: `overdue=true|false` (open and due before today in UTC), `due_before=YYYY-MM-DD` (items due strictly before that UTC date, done items included, so use `status=open` for what is still to do; "due this week" is `due_before=<next Monday>`; combined with the other filters by AND; 400 naming `due_before` if not a valid date), `status=open|done`, `owner` (case-insensitive email), `service_id`, `incident_id` (only items of that incident; an unknown incident, or one without a postmortem, is 200 `[]`; 400 unless a positive integer), `team` (exact, case-sensitive owner team of the incident's service; an unknown team is 200 `[]`; 400 when blank), `q` (title search: trimmed, case-insensitive substring, `%` and `_` literal; ANDed with the other filters; 400 naming `q` when blank or longer than 200 characters, and when repeated), `since` (ISO-8601 with an offset, encode `+` as `%2B`: only items created at or after it, inclusive; 400 naming `since` if invalid); optional `order` (`asc` or `desc`) sorts by creation time, then id, in that direction instead of the default due date, then id (400 naming `order` on any other value); optional `limit` (integer 1..100) returns only the first N after filtering and ordering (applied after `overdue`); without it all are returned; 400 `limit must be between 1 and 100` when outside 1..100 or not an integer; optional `offset` (integer 0..10000, default 0) skips that many items after filtering and ordering, before `limit`; 400 `offset must be between 0 and 10000` otherwise; 400 on other invalid values. Any other query parameter is a 400 naming it, and so is any parameter given more than once (`<name> must not be repeated`). Each item adds `incident_id`, `service_id`, `service_name` and `overdue`. The response carries a weak `ETag` computed from the body; a request whose `If-None-Match` matches it (weak comparison, a list or `*`) gets 304 with no body and the `ETag`. 400 never carries one. Sets `X-Total-Count`: the number of matching items before `offset` and `limit`, on 200 and 304, absent on 400. Responses, including 304 and 400, carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, and `Vary: Accept-Encoding`, and echo the request's `X-Request-Id` header (1-128 printable ASCII characters); none is sent when it is absent or invalid
- `GET /action-items/summary`: counts per owner as `[{owner_email, open, overdue, done}]`, ordered by overdue desc, then owner_email asc. Emails are trimmed and lowercased; `open` is every not-done item, so `overdue` is a subset of it. With `?by=owner` the response is instead `{summary: [...the array above], byOwner: [{owner, open, done}]}`, ordered by open desc, then owner asc; any other `by` value is a 400. `?service_id=<n>` counts only items of postmortems on that service's incidents (a non-positive-integer value is a 400; an unknown service gives `[]`). `?team=<name>` counts only items whose incident's service has that owner team (trimmed, exact case-sensitive match, ANDed with `service_id`; a blank value is a 400; an unknown team gives `[]`, or `{summary: [], byOwner: []}` with `by=owner`); a repeated query key is a 400, and so is any unknown query parameter (`issues[].keys` names it). Responses, including 400, carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. It also sets `Cross-Origin-Resource-Policy: same-origin` on every response (200, 400).
- `GET /action-items/:id`: one action item, as POST and PATCH return it plus `overdue` (boolean, same rule as `GET /action-items`: open and due before today in UTC); 404 `action item <id> not found` for an unknown or non-numeric id; a 200 carries a weak `ETag` hashed from the body, and a matching `If-None-Match` (weak comparison, list or `*`) gets 304 with no body that keeps `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (never on a 404)
- `PATCH /action-items/:id`: edit title, owner_email (max 254 chars after trimming), due_date or status (open or done); the body must be sent as `application/json` (a missing or other Content-Type is 415, checked after the 404 for an unknown id); a `title` that is empty or only whitespace is a 400 `invalid request` and nothing in the body is applied
- `DELETE /action-items/:id`: delete an action item
- `GET /oncall`: the current on-call person for each team (teams whose rotation has not started are omitted); responses carry `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and a weak `ETag`; a matching `If-None-Match` gets a bodiless 304 that keeps all three headers; every 200 logs one line `oncall.listed count=<n>` with the number of teams returned
- `GET /oncall/:team`: get a team's rotation; responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 404
- `GET /oncall/:team/next`: get the next weekly shift on a team's rotation; responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 404
- `GET /oncall/:team/schedule`: list the next N (1-12, default 4) upcoming on-call handovers as `[{person, starts_at, ends_at}]` with ISO-8601 UTC timestamps; shifts are midnight-to-midnight UTC weeks, so each handover's `ends_at` equals the next handover's `starts_at`; the first entry is the week after the current one (matching `/next`); optional `from=YYYY-MM-DD` (a real date, read as 00:00 UTC; 400 otherwise) lists handovers as if it were that instant, so the first entry is the shift after the one containing `from` (a `from` on a handover day skips that day's shift; read `/oncall/:team` or the previous week for who covers `from` itself); past dates are allowed and dates before `rotation_start` start at the rotation start; `count` applies after `from`; if the rotation has not started, the schedule begins at `rotation_start` (the first entry is the start itself); 404 when the team has no rotation; responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, also on 400
- `POST /oncall/:team/rotation`: set a team's rotation (replaces the whole rotation). JSON body: `people` (required, 1 to 50 non-blank names, trimmed, at most 100 characters each, unique case-insensitively; order matters: each person has a 1-week shift in order, then it rotates and wraps) and `rotation_start` (required, `YYYY-MM-DD`, a real date; the rotation starts UTC-midnight on that date; before that date, `GET /oncall/:team` returns 404 `rotation has not started`). Returns 200 with `{team, people, rotation_start}`; 400 for invalid body, over 50 people, a name over 100 characters (the issue path is `people` and the index) or a duplicate person (`duplicate person`); 404 `team <name> not found` if no service has that owner team
- `DELETE /oncall/:team/rotation`: remove a team's rotation (204; 404 when the team has none)

## Service archiving

Archiving retires a service without deleting it: history stays, and new incidents are refused. Archiving does **not** pause webhooks or escalation for incidents that are already open (see [RUNBOOK.md](RUNBOOK.md#archived-services-webhooks-and-on-call)).

**API.** `POST /services/:id/archive` and `POST /services/:id/unarchive` are idempotent; archiving again keeps the first `archived_at`. `GET /services` hides archived services unless `?archived=true`. `POST /incidents` for an archived service returns 409. See the endpoint list above.

**Web.** The services page has a "Show archived" checkbox and marks archived services "Archived". The service page has an "Archive service" / "Unarchive service" button.

**CLI.** `tidepool services list --archived` lists archived services, and `tidepool services archive <name|id>` and `tidepool services unarchive <name|id>` archive and unarchive one; see [tidepool services](#tidepool-services) for these and `services show`. `tidepool services create <name> --team <team> [--json]` creates a service and prints its id and name; a 409 name conflict exits 1 with the API message.

## Planned maintenance and public status

A service can have scheduled maintenance windows. Time inside a window is not
counted as SLO downtime (the 30-day denominator is unchanged), and a SEV1 or
SEV2 incident created on a service during an active window is capped to SEV3
unless `force_severity` is set. Incidents become public once they have a public
update, and the unauthenticated `/status` page and `/public` endpoints show
service status, upcoming maintenance, 90-day uptime and public updates without
exposing internal details.

## Probe

`probe/` is a small Go binary that polls HTTP endpoints and reports up/down results
to `POST /probes/results`. See [probe/README.md](probe/README.md) for build, config and
behavior.

## Rate limiting

The API limits each client IP to `RATE_LIMIT_MAX` requests (default 100) per
`RATE_LIMIT_WINDOW_MS` (default 60000) and answers 429 with `Retry-After` beyond
that. Every other response, including 404, 500 and the 429, carries `RateLimit-Limit`,
`RateLimit-Remaining` and `RateLimit-Reset` (seconds until the window resets), so clients
can slow down before they hit the limit. `/health`, `/healthz` and `/healthz/ping` are exempt. Counters are in memory, so this
assumes a single instance.

The client key is the direct peer's address. `X-Forwarded-For` is trusted only when
that peer is listed in `TRUSTED_PROXIES`, a comma-separated list of IPs and CIDRs
(for example `10.0.0.0/8,fd00::/8`). The default is empty: never trust the header.
For a trusted peer the key is the right-most `X-Forwarded-For` entry that is not itself
a trusted proxy. If the header is missing, every entry is trusted, or the chosen entry
is not a valid IP, the key is the peer; if the peer address is unavailable it is
`unknown`. A bad `TRUSTED_PROXIES` entry stops the API at startup.

**With the default, every client behind the nginx proxy shares one bucket** (the proxy's
address). Set `TRUSTED_PROXIES` to the proxy's address or CIDR. The proxy must append to
the header rather than pass it through (`$proxy_add_x_forwarded_for`, as in
`web/nginx.conf.template`). The `rate_limited` log's `ip` field shows the key in use; if
it is always the proxy's address, `TRUSTED_PROXIES` is wrong. The line also carries the
request's `method`, `path` and the `limit`, so a 429 on a write can be told from one on
a read.

## Incident retention

The API archives and then deletes resolved incidents once they are older than
`TIDEPOOL_RETENTION_DAYS` (default 365). The value must be a positive integer; 0, a
negative number, a non-integer or a blank value falls back to 365 and logs
`retention_days_invalid`. No value of this variable turns retention off: set
`RETENTION_TICK_MS=0` to disable the worker (default tick 3600000 ms, one hour). Both
are read at api startup, and the first tick runs immediately.

- **Pruned:** incidents with status `resolved` whose `resolved_at` is older than the
  cutoff, oldest first, at most 100 per tick. Unresolved incidents are never pruned. A
  resolved incident whose postmortem has an open action item is kept until the item is closed.
- **Deleted for good:** the incident, its timeline, escalations, updates, tags, watchers, postmortem
  and action items.
- **Kept:** one row per pruned incident in the `incident_archive` table: `id`,
  `service_id`, `title`, `severity`, `created_at`, `resolved_at` and `deleted_at`. Archive
  rows are never pruned.

Deletes cannot be undone from within Tidepool. See the "Incident retention" entry in
`RUNBOOK.md` before upgrading.

## Escalation

An incident that is still `triggered` after its service's `escalation_timeout_minutes`
is reassigned to the next person in the service's rotation, and each further timeout
moves it on again; acknowledging the incident stops escalation. Each escalation also
records an `incident.escalated` webhook event (see Webhook events); no new endpoints or env vars.
See [Runbook: Slack notification channel](#runbook-slack-notification-channel) to notify a Slack channel.

The timeline entry reads `Escalated from Ann to Bob after 15 minutes without
acknowledgement` for a 15-minute timeout, and `Escalated from Ann to Bob after 1 minute
without acknowledgement` for a 1-minute timeout.

An in-process worker checks every `ESCALATION_TICK_MS` (default 30000; `0` disables
it, for deployments that run it elsewhere). It assumes a single instance, and
escalations can fire up to one tick late.

A budget alert opens when a service's 1h burn rate reaches `SLO_BURN_THRESHOLD` (default
14.4, the fast-burn page for 2% of a 30-day budget in an hour; invalid values fall back to
the default) and resolves when it drops below. One alert is recorded per crossing. A worker
evaluates every `BUDGET_ALERT_TICK_MS` (default 30000; `0` disables it), and the SLO
endpoints evaluate on read. Opens and resolves are logged as JSON (`budget_alert_opened`,
`budget_alert_resolved`); worker failures as `budget_alert_worker_error`.
A `maintenance.started` webhook event is emitted when a maintenance window becomes active
(`starts_at <= now < ends_at`). A worker checks every `MAINTENANCE_TICK_MS` (default 30000; `0`
disables it); it assumes a single instance, and events can fire up to one tick late. Each window
fires at most once, tracked by `started_event_at`. Windows canceled before they start, or that
elapsed entirely unobserved, emit nothing, and windows already active or past when the column
was migrated never fire. Editing a scheduled window's `starts_at` moves the event with it. Emits are
logged as JSON (`maintenance_started_emitted`); worker failures as `maintenance_worker_error`.
SLO downtime excludes the service's maintenance windows (active or completed; canceled only up to `canceled_at`), for the 30-day window and the burn rates.

## Webhook delivery

An in-process worker sends pending webhook deliveries every `WEBHOOK_TICK_MS` (default 5000; `0`
disables it). Each attempt is a `POST` of the event JSON with `Content-Type: application/json`,
`User-Agent: Tidepool-Webhooks/1`, `X-Tidepool-Event`, `X-Tidepool-Delivery`,
`X-Tidepool-Timestamp` (unix seconds) and `X-Tidepool-Signature: sha256=<hex>`. The signature is
the lowercase hex HMAC-SHA256 of the raw request body keyed with the subscription secret, so a
receiver verifies it by recomputing the HMAC over the bytes it received.

Any 2xx succeeds. Redirects are not followed (a 3xx fails), and an attempt is aborted after
`WEBHOOK_TIMEOUT_MS` (default 10000). A failure is retried after 30 s * 2^(attempt-1) (30 s, 1 m,
2 m, 4 m, ...) capped at 1 h; after `WEBHOOK_MAX_ATTEMPTS` (default 6) failed attempts the
delivery is `failed`. Every attempt is recorded in `webhook_attempts` (status code, duration,
error). A delivery whose subscription is paused is not sent and stays pending until it is
resumed. Deliveries are claimed with a lease so overlapping ticks never send twice; like the other
workers this assumes a single instance. Sends are logged as `webhook_delivery`, gave-up deliveries
as `webhook_delivery_failed`, and worker failures as `webhook_worker_error`.

### Secret encryption at rest

Webhook secrets are stored encrypted (AES-256-GCM, random IV per value, stored as
`enc:v1:<iv>:<tag>:<ciphertext>`). The key comes from `TIDEPOOL_SECRET_KEY`: 32 bytes, given as 64
hex characters or as base64 (generate one with `openssl rand -base64 32`). Signatures are computed
with the decrypted secret and are unchanged; the API still returns a secret only on create and
rotate.

- On start with a key set, any remaining plaintext secret is encrypted (idempotent) and
  `{"event":"webhook.secrets_migrated","count":N}` is logged; `count` is 0 once migrated.
- With no key set, the API refuses to start (`webhook.secret_key_missing`) if any webhook or Slack notification channel exists.
  With no webhooks it starts, and `POST /webhooks` and a secret rotation return 503.
- A wrong or changed key makes deliveries fail (attempt error, `webhook.secret_decrypt_failed` log
  line); it never signs with a wrong secret.
- Key rotation: set the new key in `TIDEPOOL_SECRET_KEY` and the old one in the optional
  `TIDEPOOL_SECRET_KEY_PREVIOUS`. Decrypt tries the current key, then the previous one. On start every
  webhook secret and Slack URL that is plaintext or only readable with the previous key is re-encrypted
  under the current key and `{"event":"secrets.reencrypted","rewritten":N,"failed":M}` is logged
  (`rewritten` is 0 on later starts). A row readable under neither key is logged as
  `secrets.reencrypt_failed` (id only), counted in `failed`, and left as is; startup continues.
  The API refuses to start if the previous key is set without the current key, or is malformed
  (`webhook.secret_key_invalid`). See the runbook before dropping the previous key.
  Losing both keys makes stored secrets unrecoverable: rotate each secret with `PATCH /webhooks/:id`.

A test ping (`POST /webhooks/:id/ping`) is signed and headed like any delivery, uses a fixed 10 s timeout (not `WEBHOOK_TIMEOUT_MS`) and is logged as `webhook.ping`. It adds no env vars.

### Runbook: Slack notification channel

Escalations can post to a Slack channel owned by the service's team.

1. In Slack, create an incoming webhook for the target channel (Slack app, then Incoming
   Webhooks). The URL looks like `https://hooks.slack.com/services/...` and is a secret.
2. Set `TIDEPOOL_SECRET_KEY` on the API first (see [Secret encryption at rest](#secret-encryption-at-rest)),
   because the URL is stored encrypted. Without it, adding a Slack channel fails with 503, and the
   API refuses to start if Slack channels already exist.
3. Add the channel. The team is the service's `owner_team` name (URL-encoded in paths), and it must
   match at least one service, or create returns 404 `team <name> not found`. The URL must be https,
   host `hooks.slack.com`, path starting `/services/`, at most 2000 characters.
   - CLI: `tidepool channels add --team <team> --kind slack --webhook-url <url> --name "#oncall"`
   - Web app: the Channels page, linked as "Channels for <team>" from a service's detail page.
   - API: `POST /teams/<team>/channels` with `{"kind":"slack","webhook_url":"<url>","name":"#oncall"}`
4. Verify: let an incident escalate (or trigger a test one) and run `tidepool timeline <id>`. A
   `notification` entry reads `Notified slack channel #oncall of escalation to <name>`; a failure
   reads `Failed to notify slack channel #oncall: <reason>` (`HTTP <status>`, `timed out` or
   `request failed`) and never shows the URL. A channel with no name is shown as `#<id>`. The log
   lines are `notification_sent` and `notification_failed`.
5. Rotate or remove: `tidepool channels list --team <team>` shows the ids, and
   `tidepool channels remove --team <team> <id>` removes one. To rotate, add the new channel, then
   remove the old one, or `PATCH /teams/<team>/channels/<id>` with a new `webhook_url` (API only; the
   CLI has no edit command).
6. Behaviour: sends are best effort, once per escalation, with a 10 s timeout and no retries. They
   never delay or block an escalation, and a failing channel does not stop the others. The URL is
   never shown again after it is added; the API returns only `webhook_url_set: true`. Email
   channels are recorded, but only logged until a mail provider exists.

## Ingest service

`ingest/` is a small Python service that turns Alertmanager and Grafana alert webhooks into incidents (open on firing, acknowledge and resolve on resolved). See [ingest/README.md](ingest/README.md) for configuration, run and test commands.

## CLI

`tidepool` lets an on-call engineer work an incident from the terminal. It talks to the API over HTTP and has no runtime dependencies. Commands are documented one per section below.

### Quick start

```
npm run dev -w api                          # terminal 1: API on port 3000
npm run build -w cli                        # terminal 2, from the repo root
export TIDEPOOL_URL=http://localhost:3000
npx tidepool incidents list                 # what is open
npx tidepool incidents show 1               # details, timeline, escalations
npx tidepool incidents ack 1                # take it
npx tidepool incidents note 1 --author ann "rolling back the deploy"
npx tidepool incidents resolve 1            # done
```

`npx tidepool oncall <service>` tells you who to page. `npx tidepool slo` shows error budgets and burn rates. `npx tidepool status` shows public service status and uptime.

Build and run it from the repo root:

```
npm install
npm run build -w cli
npx tidepool --help
```

The API base URL comes from `--url`, else `TIDEPOOL_URL`. There is no default. `--help`, `--version` and `completion` work without it. `TIDEPOOL_AUTHOR` is the default author for `incidents note`. `TIDEPOOL_USER`, when non-blank, is sent as `X-Tidepool-User` on `incidents ack` and `incidents resolve`, so the API records that person as `acknowledged_by` / `resolved_by`.

```
npx tidepool --url http://localhost:3000 <command>
TIDEPOOL_URL=http://localhost:3000 npx tidepool <command>
```

Global options (`--url`, `--tz`, `--timeout`, `--deadline`, `--help`/`-h`, `--version`) may come before or after the command.

`--timeout <dur>` (or `TIDEPOOL_TIMEOUT`) limits each API request, headers and body, to `<dur>`: `500ms`, `30s`, `2m` or a bare number of seconds; the default is 30s and `0` disables it. The flag beats the env var, and an empty env var counts as unset. A request that runs over exits 1 with `error: request to <url> timed out after <dur> (raise it with --timeout or TIDEPOOL_TIMEOUT)`; an invalid value exits 2. The limit is per request, so paged or multi-request commands (`incidents list`, `import`) can take longer in total.

`--deadline <dur>` (or `TIDEPOOL_DEADLINE`) limits the whole command, however many requests it makes or 429 waits it sits through: same units as `--timeout`; the default is 60s and `0` disables it. The flag beats the env var, and an empty env var counts as unset. A command that runs over exits 1 with `error: command exceeded the overall deadline of <dur> (raise it with --deadline or TIDEPOOL_DEADLINE)`; an invalid value exits 2.

Error hints: after the `error:` line, a failed API call prints one `hint:` line on stderr; exit codes do not change. `<url>` is the API base URL and `<dur>` prints like `30s` or `60s`.

- API unreachable: `hint: check TIDEPOOL_URL / --url, and that the API answers: curl <url>/healthz`
- Request timeout: `hint: the API is slow or down; retry, or raise --timeout (now <dur>); see RUNBOOK "tidepool CLI hangs or fails"`
- Overall deadline: `hint: the command took too long overall; raise --deadline (now <dur>) or set TIDEPOOL_DEADLINE, 0 disables it; see RUNBOOK "tidepool CLI hangs or fails"`
- HTTP 429 (after any retries): `hint: rate limited (100 req/min per IP); wait the Retry-After time and retry`
- HTTP 5xx: `hint: the API failed; check its health with curl <url>/healthz and retry; see RUNBOOK`

Other errors (4xx, usage errors) print no hint.

Times are printed in UTC (`2026-01-02 03:04:05Z`) unless you pass `--tz <IANA zone>` or set `TIDEPOOL_TZ`, for example `--tz Europe/Berlin` prints `2026-01-02 04:04:05 CET`. The flag beats `TIDEPOOL_TZ`; an empty `TIDEPOOL_TZ` counts as unset; an invalid zone exits 2. Zones with no English abbreviation print a GMT offset such as `GMT+5:30`. `--json` and `export` output, and `--from`/`--to` input, stay UTC. `timeline` keeps its ISO-8601 UTC form unless a zone is chosen.

Exit codes: `0` ok, `1` runtime or API error, `2` usage error (unknown command, missing URL).

### tidepool completion

```
tidepool completion <bash|zsh>
```

Prints a completion script for the shell on stdout. It completes command names, and the subcommand names of commands that have them (for example `incidents list|show|…`, `webhooks list|create|…`, `oncall next|set`), read from the registered commands. It does not complete options, ids or service names. Global options (`--url`, `--tz`, `--timeout` with their values, `-h`) may come before the command. It needs no API URL, so it can run from a shell profile:

```
# bash, in ~/.bashrc
source <(tidepool completion bash)

# zsh, in ~/.zshrc (after compinit)
source <(tidepool completion zsh)
# or save it on $fpath as _tidepool
tidepool completion zsh > "${fpath[1]}/_tidepool"
```

Exit codes: `0` the script is printed, `2` the shell is missing, not `bash` or `zsh` (`error: unsupported shell "<x>"; use bash or zsh`), or an extra argument or unknown option is given (`error: …` and the usage line on stderr, nothing on stdout).

### tidepool oncall

Show who is on call for a service, from the service's own rotation.

```
tidepool oncall <name|id> [--json]
tidepool oncall --all [--json]
tidepool oncall set <team> --people <name,name,...> --start YYYY-MM-DD [--json]
```

```
$ tidepool oncall billing
Service  Billing (#1)
On call  Ada Lovelace ada@example.com
Shift    2026-01-05 00:00:00Z -> 2026-01-12 00:00:00Z
```

`--json` prints the raw on-call object. Times are UTC.

`--all` lists every team's current on-call person (`GET /oncall`) as TEAM, ON CALL and SHIFT END, the end of the week's shift in `--tz` (UTC midnight boundaries). It cannot be combined with a service name or `next` (exit `2`). Teams whose rotation has not started are omitted; with none it prints `No on-call rotations.` (exit `0`). `--json` prints the raw array. Exit codes: `0` ok, `1` no rotation, rotation not started, or API error (`error: <name>: <message>`), `2` unknown service (the known names are listed) or missing argument.

`set <team>` replaces the team's whole rotation (`POST /oncall/:team/rotation`) without asking, so any existing rotation is overwritten. `--people` is a comma-separated list in shift order (each name is trimmed) and `--start` is the `YYYY-MM-DD` date the rotation starts (UTC midnight); both are required. It prints Team, People and Start, or the API response with `--json`. Before sending anything it rejects an empty name (`a,,b`), a duplicate name compared case-insensitively (`error: duplicate person: <name>`), a `--start` that is not a real `YYYY-MM-DD` date (`error: --start must be a valid date (YYYY-MM-DD): "<value>"`), a missing flag, an unknown option or a missing or extra team (exit `2`). An unknown team prints `error: team <team> not found` and any other API 400 (for example over 50 people, or a name over 100 characters) prints `error: <message>` (exit `1`).

### tidepool slo

Show SLO status and error budget, for all services or one.

```
tidepool slo [service] [--json] [--alerts]
```

```
$ tidepool slo
SERVICE  TARGET   AVAILABILITY  BUDGET LEFT      BURN 1H  BURN 6H  ALERT
Billing  99.900%  99.912%       39m 24s          0.50x    0.25x
search   99.900%  99.500%       over by 23m 28s  20.00x   n/a      ALERT
```

With a service name or id it prints a detail view: target, window, availability, budget used/total/remaining (or `over budget by ...`), burn rates and the open alert, if any. `n/a` means the burn rate is undefined (a 100% target). `--json` prints the API object (or array). Exit codes: `0` ok, `1` unknown or ambiguous service (the known names are listed) or API error, `2` too many arguments or an unknown option.

`--alerts` with a service lists its budget alerts, open and resolved, newest first, instead of the detail view; it needs a service (exit `2` without one). Times are in `--tz`; `open` means the alert is not resolved, and an empty list prints `no budget alerts`. With `--json` it prints the API array.

```
$ tidepool slo search --alerts
ID  TRIGGERED             RESOLVED              BURN 1H  THRESHOLD
7   2026-01-06 00:30:00Z  open                  20.00x   14.40x
4   2026-01-04 10:00:00Z  2026-01-04 11:15:00Z  15.50x   14.40x
```

### tidepool report

Print the weekly report: response times, weekly volume, SLO budget and open action items. It calls `GET /reports/weekly` once; with no flags the API default is the last 7 days.

```
tidepool report [[--from <date|ISO>] [--to <date|ISO>] | [--week <YYYY-Www>]] [--team <name>] [--include-loadtest] [--json]
```

- `--from` / `--to`: `YYYY-MM-DD` is a whole UTC day (start of day for `--from`, end of day for `--to`); otherwise a full ISO-8601 date-time with a timezone, such as `2026-01-07T02:00:00Z`. Either can be given alone.
- `--week`: one UTC ISO week, Monday to Sunday inclusive, sent to the API unchanged. It cannot be combined with `--from` or `--to` and must not be empty.
- `--team`: limit the report to one team by name; must not be empty.
- `--include-loadtest`: include `loadtest-` services, which are left out of every section otherwise. It is a plain flag, so `--include-loadtest=false` is a usage error.
- `--json`: print the API response as pretty-printed JSON, unchanged; `--tz` has no effect and times stay UTC.

The global `--url`, `--tz`, `--timeout` and `-h` also apply.

The text output starts with `Weekly report <from> .. <to>` in `--tz`, plus a `Team:` line when `--team` is set, then four sections:

- `Response times`: SERVICE, INCIDENTS, MTTA MEDIAN, MTTA P90, MTTR MEDIAN and MTTR P90. Durations are compact (`12m30s`, `1h5m`, `2d3h`) and `-` means none. An empty range prints `no incidents in range`.
- `Weekly volume`: WEEK, SEV1 to SEV4 and TOTAL; `no data` when empty.
- `SLO budget (current 30 days)`: SERVICE, AVAILABILITY and BUDGET LEFT; a negative budget shows as `over by ...`. `no services` when empty.
- `Open action items`: a line `N open, M overdue`, then `#id title  due ...  owner ...` with `OVERDUE` appended where it applies; `none` when empty.

```
$ tidepool report --week 2026-W49 --team core
Weekly report 2026-12-01 00:00:00Z .. 2026-12-07 23:59:59Z
Team: core

Response times
SERVICE  INCIDENTS  MTTA MEDIAN  MTTA P90  MTTR MEDIAN  MTTR P90
search   2          4m           9m30s     1h5m         2h10m

Weekly volume
WEEK        SEV1  SEV2  SEV3  SEV4  TOTAL
2026-12-01  0     1     1     0     2

SLO budget (current 30 days)
SERVICE  AVAILABILITY  BUDGET LEFT
search   99.500%       over by 23m 28s

Open action items
2 open, 1 overdue
#7 Add retry to search client  due 2026-12-05  owner ana@example.com  OVERDUE
#9 Document failover  due 2026-12-20  owner -
```

Exit codes: `0` success, including an empty report. `1` API error (a 4xx or 5xx, such as a malformed `--week`) or unreachable API, with `error: <message>` on stderr. `2` usage error, with no request made: a bad or non-ISO `--from` or `--to` (including a date-time without an offset), `--from` after `--to`, `--week` together with `--from` or `--to`, an empty `--week` or `--team`, an unknown option, or an extra argument.

### tidepool status

Show the public status and uptime (the last 90 days unless `--days` is given) of all services, or one.

```
tidepool status [service] [--days <n>] [--json]
```

```
$ tidepool status
SERVICE  STATUS       MAINTENANCE                             UPTIME 90D
Billing  operational                                          99.500%
mail     maintenance  Migration (until 2026-01-06 04:00:00Z)  99.990%
```

Status is `operational`, `degraded`, `outage` or `maintenance`. The uptime is the plain average of the daily values (today's partial day counts as one day); `n/a` means the API has no uptime days for the service. With a service name or id it prints a detail view that also shows the active and next scheduled maintenance. `--days <n>` (an integer 1-90, default 90) sends `?days=` to `GET /public/uptime`; the column heading (`UPTIME 7D`) and the detail line (`Uptime 7d`) show the `days` the API returned. `--json` prints `{status, uptime}` as the API returned them (the full responses, even with a service argument), so `uptime.days` is the chosen window. Times are UTC. Exit codes: `0` whenever the calls succeed, whatever the status (so an outage does not fail scripts), `1` unknown or ambiguous service (the known names are listed) or API error, `2` too many arguments, an unknown option, or a `--days` that is not an integer from 1 to 90 (no request is made).

### tidepool timeline

```
tidepool timeline <id> [--since <duration>] [--limit <n>] [--json]
```

Prints an incident's timeline, oldest first. `--since` keeps entries from the last duration (an integer plus m, h, d or w); `--limit` keeps the first n. `--json` prints the entries as a pretty-printed JSON array, as the API returned them (`created_at` stays UTC; `--tz` has no effect), and `[]` when there are none. The `showing first N of M entries` notice and errors go to stderr. Exit codes: `0` ok, `1` unknown incident (`error: <message>` on stderr), `2` bad id or option.

### tidepool postmortem

Show the postmortem of an incident with its timeline and action items.

```
tidepool postmortem <incident id> [--json]
tidepool postmortem create <incident id> [--json]
tidepool postmortem list [--state draft|in_review|published] [--json]
```

```
$ tidepool postmortem 12
Postmortem #5 for incident #12
State       draft
Summary     -
Impact      Checkout down 20m
Root cause  -

Timeline
  2026-01-01 00:05:00Z  detected  Alert fired

Action items
  TITLE        OWNER            DUE         STATUS
  Add alert    ada@example.com  2026-02-01  open
  Fix runbook  ada@example.com  2026-02-01  done
```

It calls `GET /incidents/:id/postmortem`, then `GET /postmortems/:id/action-items`. The id is a positive integer incident id. Empty fields print `-`, and an empty timeline or action items list prints `(none)`. A `Published` line appears only when the state is `published`. Times are UTC unless `--tz` is set. `--json` prints `{postmortem, action_items}`. Exit codes: `0` success, `1` the incident or its postmortem is not found (`error: <API message>` on stderr) or another API or network error, `2` the id is missing, not a positive integer, or more than one is given (no request is made).

`postmortem create <incident id> [--json]` calls `POST /incidents/:id/postmortem` (no body) and prints `Created postmortem #<id> for incident #<incident id> (draft)`; `--json` prints the new postmortem alone. The API only allows it for a resolved SEV1 or SEV2 incident without a postmortem. A 404 or 409 exits 1 with `error: <API message>` on stderr, a missing, non-positive-integer or extra id exits 2 with no request.

`postmortem list [--state draft|in_review|published] [--json]` calls `GET /postmortems` (with `?state=` when filtered) and prints a table of `INCIDENT`, `STATE` and `CREATED` (UTC unless `--tz` is set), newest first. With no match it prints `no postmortems` (or `no <state> postmortems`) and exits 0; `--json` prints the API array, `[]` when empty. An invalid or empty `--state`, or an extra argument, exits 2 with no request.

### tidepool tags

```
tidepool tags [--json]
```

Lists the tags in use with their incident counts, from `GET /tags`, sorted by tag (code-unit order, also applied in the CLI). Columns are `TAG` and `COUNT`; prints `no tags` when there are none. `--json` prints the sorted `[{tag, count}]` array (`[]` when empty). Exit codes: `0` success, `1` API or network error, `2` an extra argument is given.

### tidepool export incidents

Writes the incidents CSV (`GET /reports/incidents.csv`) to stdout exactly as the API sent it, so redirecting works. Errors and hints go to stderr. Incidents of `loadtest-` services are left out, as in the API default; the command has no flag to include them.

```
tidepool export incidents --from <date|ISO> --to <date|ISO> [--team <name>] [--service <id>] [--severity SEV1..SEV4]... [--status triggered|acknowledged|resolved]... > incidents.csv
```

`--from` and `--to` are required: `YYYY-MM-DD` (from is the start of that UTC day, to the end of it) or a full ISO-8601 date-time with a timezone. `--service` is the numeric service id. `--severity` and `--status` are repeatable (values are OR-ed within a flag, the two flags are ANDed); an unknown value (case-sensitive) is a usage error naming the allowed values. Exit codes: `0` success, `1` API error (for example a range over 366 days) or unreachable API, `2` missing or invalid flag or value, `--from` after `--to`, or an unknown subcommand.

### tidepool export <id>

Exports one incident (`GET /incidents/:id/export`) with its timeline, public updates, postmortem and action items.

```
tidepool export <id> [--format json|md] [--out|--output <file>]
```

`--format` is `json` (default, pretty-printed) or `md` (Markdown as the API returned it). Without `--out` the document goes to stdout; with `--out` (or its long name `--output`; giving both is a usage error) it is written to the file (replacing it) and nothing is printed. The file is only written after the API answers, so an error leaves it untouched. Exit codes: `0` success, `1` API error (for example 404), unreachable API or a file write failure, `2` bad `--format`, both `--out` and `--output`, an unknown option, or an unknown subcommand (any id that is not a positive integer).

### tidepool import

Creates an incident from a JSON export file, replaying its notes as new timeline entries.

```
tidepool import <file|->
```

`<file>` is a JSON file from `tidepool export <id> --format json`. `-` reads from stdin; a TTY on stdin is a usage error. The export must have `version: 1`.

**Imported:** incident `service_id`, `title` and `severity` (the new incident starts triggered, now, and the severity is preserved even if the service is in maintenance). Incident `responder` (deprecated `assignee` is also accepted and prints a warning on stderr; both must match if present). Timeline entries with `kind: "note"`: non-empty `body`, and `author` if present. Notes are replayed oldest first by `created_at`, then `id` as new notes on the new incident.

**Not imported:** status (new incident starts triggered), timestamps (re-created now), owner (distinct from responder), escalations and status-change timeline entries, postmortem and action items, tags and public updates.

**Behavior:** The incident is created first, then each note is added. A 429 on create is not retried, so re-running is safe if nothing was created. A 429 on a note is retried up to 3 times using `Retry-After`. If a note fails, the message names which note and prints the new incident id; re-running would create a second incident, so add the remaining notes by hand. Success prints `created incident <id>`.

Exit codes: `0` success, `1` API error (for example 404 on create) or a note failure, `2` unreadable file, invalid export (`invalid export file: …`), or bad arguments (missing file, TTY on stdin with `-`).

### tidepool maintenance

List, create, edit and cancel maintenance windows.

```
tidepool maintenance list [service] [--state scheduled|active|completed|canceled] [--json]
tidepool maintenance create <service> --title <t> --start <iso> --end <iso> [--description <d>] [--json]
tidepool maintenance edit <id> [--title <t>] [--start <iso>] [--end <iso>] [--description <d>] [--json]
tidepool maintenance cancel <id> [--yes] [--json]
tidepool maintenance overlaps --from <date|iso> --to <date|iso> [--service <id|name>] [--json]
```

```
$ tidepool maintenance list
ID  SERVICE  TITLE       START                 END                   STATE
7   Billing  DB upgrade  2026-01-07 02:00:00Z  2026-01-07 03:00:00Z  scheduled
```

`--start` and `--end` (in `create`) must be ISO-8601 date-times with a timezone (`2026-01-07T02:00:00Z` or `+02:00`); date-only values are rejected, as is an end that is not after the start. Rules about the past and overlapping windows are enforced by the API, and its message is printed.

`edit` changes a window in place (`PATCH /maintenance/:id`) and sends only the flags given; at least one is required (else exit 2). `--start` and `--end` follow the `create` rules, and when both are given the end must be after the start; with only one, the API checks it against the stored window (400). The API rejects edits to completed or canceled windows, a changed start on an active window, and overlaps (409); its message is printed with exit 1.

`cancel` cancels a window immediately and cannot be undone, so it asks `Cancel maintenance window <id>? [y/N] ` on stderr first (only `y` or `yes` confirms). `--yes` / `-y` skips the prompt. Answering no (or empty input) prints `aborted` and exits 1 without canceling; when stdin is not a terminal and `--yes` is missing it exits 2 with `refusing to cancel without confirmation: pass --yes`. `--json` does not change the prompt, so scripts must pass `--yes`.

`overlaps` queries which non-canceled maintenance windows overlap a given time slot. `--from` and `--to` are required: each accepts a date in UTC (`YYYY-MM-DD`, expanded as the day's start or end respectively) or an ISO-8601 date-time with an offset. `--to` must be after `--from`. Optional `--service` filters to a service (name or id). `--json` prints the API object (or array). Exit codes: `0` ok, `1` API error (`error: <message>`), `2` usage error (unknown option or service, bad date or time, `--to <= --from`, missing `--from` or `--to`).

### tidepool webhooks

List, create, update, pause, resume and delete webhook subscriptions; view and redeliver deliveries; send a test ping.

```
tidepool webhooks list [--service <id|name>] [--paused] [--json]
tidepool webhooks create --target <url> --events <comma list> [--service <id|name>] [--description <text>] [--secret <s>] [--json]
tidepool webhooks update <id> [--target <url>] [--events <comma list>] [--description <text>] [--service <id|name>|--no-service] [--json]
tidepool webhooks pause <id> [--json]
tidepool webhooks resume <id> [--json]
tidepool webhooks delete <id> [--yes] [--json]
tidepool webhooks deliveries <id> [--status pending|succeeded|failed] [--event <type>] [--since <duration|date>] [--limit <1-200>] [--attempts] [--json]
tidepool webhooks redeliver <id> <delivery-id> [--json]
tidepool webhooks ping <id> [--json]
```

```
$ tidepool webhooks list
ID  URL                     EVENTS                         SERVICE  PAUSED
3   https://hook.example/a  incident.created,budget.alert  Billing  no
4   https://hook.example/a  incident.created,budget.alert  all      yes
```

**list** filters by `--service` (name or id; `--paused` shows only paused subscriptions) and prints columns: `ID`, `URL`, `EVENTS`, `SERVICE` (shows `all` when no service filter is set), `PAUSED`. An empty result prints `no webhooks`.

**create** requires `--target` (an http or https URL) and `--events` (comma-separated: one or more of `incident.created`, `incident.acknowledged`, `incident.resolved`, `incident.reopened`, `incident.escalated`, `budget.alert`, `maintenance.started`). Optional `--service` limits the subscription to that service (name or id). The secret is generated by the API if omitted and printed once on stdout with `Save this secret now; it will not be shown again.` on stderr. `--secret` accepts a 16–256 character secret. `--description` is optional text. `--json` prints the created subscription with its secret.

**update** changes a subscription in place (`PATCH /webhooks/:id`) and sends only the options given; at least one is required. `--target` and `--events` are checked as in `create`, and `--events` replaces the whole list. `--service` (name or id) limits the subscription to that service; `--no-service` makes it apply to all services; giving both is a usage error. `--description ""` clears the description. It prints `updated webhook <id>` and the subscription; `--json` prints the subscription. The secret and paused state are not changed here (use `pause` and `resume`). An unknown id (404), an unknown service or a URL the API refuses (400), and a duplicate URL and service (409) exit 1 with the API's message.

**pause** and **resume** are idempotent; `pause` prints `paused webhook <id>`, `resume` prints `resumed webhook <id>`.

**delete** removes a webhook subscription; without `--yes` it prompts for confirmation (unless not on a TTY, where it exits 1 instead). It prints `deleted webhook <id>`.

**deliveries** lists the delivery log newest first by default; columns are `ID`, `EVENT`, `STATUS`, `ATTEMPTS`, `CODE`, `DURATION`, `ERROR`, `TIME`. An empty result prints `no deliveries`. Filters: `--status` (`pending`, `succeeded`, `failed`), `--event` (any event type, plus `webhook.ping` for test pings), `--limit` (1–200, default 50). `--attempts` adds one indented line per attempt under each delivery, showing `#<n>`, time, status code (or `-`), duration, and outcome (`ok`, error, or `timeout`).

**redeliver** takes a delivery id and a webhook subscription id; it returns the new or reused delivery's id. If the subscription is paused, it exits 1 with a hint to resume it.

**ping** sends one test ping now (also to paused subscriptions) and prints `ping webhook <id>: <status> in <n>ms`, or `ping webhook <id>: failed (status <code>|<error>, <n>ms)` and exit 1 when the delivery fails. `--json` prints the API's `{delivery, attempt}`; the exit code still follows the attempt.

Ids are positive integers. Exit codes: `0` ok, `1` API error (unknown subscription, 404; paused on redeliver, 409; e.g. `error: <message>`), `2` usage error (unknown option, missing `--target` or `--events`, `update` without an option or with both `--service` and `--no-service`, bad event or status, bad id, limit outside 1–200).

### tidepool services

List services, show one, and archive or unarchive one. (`create` and `update` are described in the `cli/` entry at the top of this README.)

```
tidepool services list [--archived] [--team <name>] [--search <text>] [--json]
tidepool services show <name|id> [--json]
tidepool services archive <name|id> [--json]
tidepool services unarchive <name|id> [--json]
```

- `--archived` (`list` only): show only archived services. Without it, archived services are hidden.
- `--team <name>` (`list` only): only services whose owner team is exactly that name (case-sensitive, trimmed). A blank value is a usage error.
- `--search <text>` (`list` only): only services whose name contains the text (sent to the API as `q`: trimmed, case-insensitive for ASCII letters, `%` and `_` match themselves). A blank value is a usage error. It combines with `--team` and `--archived`.
- `--json`: print the API data instead of text: the service array for `list`, `{service, stats}` for `show`, and the service for `archive` and `unarchive`.

`<name|id>` is an id when it is all digits, otherwise an exact, case-insensitive name; archived services are found too.

```
$ tidepool services list --team billing --search pay
ID  NAME          TEAM     ARCHIVED
4   Payments API  billing

$ tidepool services archive "Payments API"
archived Payments API (id 4)
```

**list** prints `ID`, `NAME`, `TEAM` and `ARCHIVED` (the archive date, blank for active services). When nothing matches it prints `no services`, with `archived`, `for team "<name>"` and `matching "<text>"` added for the filters given (for example `no archived services for team "billing" matching "pay"`), and exits 0.

**show** prints the service's name and id, then Owner team, Priority, Escalation timeout, Archived (date or `-`), Open incidents (total and by severity), Created 7d / 30d, and Last resolved (incident id and time in `--tz`, or `-`).

**archive** and **unarchive** are idempotent: they print `archived <name> (id <id>)` or `unarchived <name> (id <id>)`, or, when there is nothing to do, `<name> is already archived` or `<name> is not archived` without calling the API again.

Exit codes: `0` ok (also when nothing matches or there is nothing to archive or unarchive), `1` API or network error (`error: <message>`), `2` usage error (unknown service, with the available names listed; ambiguous name; missing or extra argument; blank `--team` or `--search`; an unknown subcommand or option, including `--archived`, `--team` or `--search` on `show`, `archive` or `unarchive`).

### tidepool incidents list

```
tidepool incidents list [--service <name|id>] [--status <triggered|acknowledged|resolved|open|all>] [--severity SEV1..SEV4]... [--owner <email>] [--responder <name> | --unassigned] [--tag <tag>]... [--search <text>] [--since <date|duration e.g. 7d>] [--until <date|duration e.g. 7d>] [--limit <n>] [--json]
```

- `--service` filters by service name (case-insensitive) or id.
- `--status` defaults to `open`, meaning `triggered` plus `acknowledged` (two API calls, merged). `all` applies no status filter.
- `--severity` filters by `SEV1`..`SEV4`; repeat it to match any of the values (OR). Any invalid value is a usage error.
- `--owner` filters by incident owner email (case-insensitive, trimmed); unowned incidents never match; combinable with other filters; blank is a usage error.
- `--tag` filters by tag; repeat it to require all of the tags (AND). A blank value is a usage error.
- `--search` keeps incidents whose title contains the text: a literal substring (no wildcards; `%` and `_` match themselves), trimmed, case-insensitive for ASCII letters only, at most 200 characters. Sent to the API as `q`, so it applies to both `open` calls and combines with every other filter. Blank, over-long or repeated is a usage error (exit 2).
- `--json` prints the merged incident array as JSON instead of a table.
- `--since` keeps incidents created at or after a cutoff: a duration (`30m`, `2h`, `7d`, `1w`, counted back from now), a date (`2026-01-01`, the start of that UTC day) or an ISO-8601 time with an offset. Anything else is a usage error.
- `--until` keeps incidents created at or before a cutoff: a duration (`30m`, `2h`, `7d`, `1w`, counted back from now), a date (`2026-01-01`, the end of that UTC day) or an ISO-8601 time with an offset. Anything else is a usage error. If both `--since` and `--until` are given, `--until` must not be earlier than `--since`.
- `--limit` keeps only the `n` newest matching incidents and stops fetching once it has them, instead of paging through every incident; they are then shown in the usual order below, so this is not the top `n` by severity. When more incidents match, `showing newest <n> incidents; more match` goes to stderr (stdout and `--json` are unchanged). `n` must be a positive integer, else a usage error (exit 2).

Rows are sorted by severity (SEV1 first), then newest first. `AGE/CREATED` shows a short relative age (`42s`, `7m`, `3h`, `2d`); `--json` keeps the full `created_at` timestamp. Prints `no incidents` when nothing matches. An invalid `--status` or `--severity` is a usage error (exit 2) naming the allowed values.

```
$ tidepool incidents list --service billing
ID  SEV   STATUS        SERVICE  RESPONDER  AGE/CREATED  TITLE
2   SEV1  triggered  Billing  Ada Lovelace  3h           Checkout down
1   SEV1  triggered  Billing  ann           3h           Payments failing
```

### tidepool incidents ack

```
tidepool incidents ack <id> [--note <text>] [--json]
```

Acknowledges an incident (`POST /incidents/:id/acknowledge`). `--note` adds a timeline note in the same transaction (1–1000 chars after trimming; a blank note exits `2`). Prints `#<id> acknowledged — <title>`; `--json` prints the returned incident instead. The API decides whether the transition is allowed and the CLI prints its message as `error: <message>`. Exit codes: `0` ok, `1` refused by the API (for example already acknowledged) or unknown id, `2` missing or non-numeric id.

```
$ tidepool incidents ack 1
#1 acknowledged — Payments failing
$ tidepool incidents ack 1
error: incident already acknowledged
```

### tidepool incidents resolve

```
tidepool incidents resolve <id> [--note <text>] [--json]
```

Resolves an incident (`POST /incidents/:id/resolve`). `--note` adds a timeline note (1–1000 chars after trimming; a blank note exits `2`). Prints `#<id> resolved — <title>`; `--json` prints the returned incident instead. Only SEV4 incidents may be resolved without being acknowledged first. The rule lives in the API and the CLI prints its refusal as `error: <message>`. Exit codes: `0` ok, `1` refused by the API or unknown id, `2` missing or non-numeric id.

```
$ tidepool incidents resolve 1 --note "fixed by rollback"
#1 resolved — Payments failing
$ tidepool incidents resolve 2
error: cannot resolve a triggered SEV1 incident (only SEV4 may skip acknowledge)
```

### tidepool incidents reopen

```
tidepool incidents reopen <id> [--note <text>] [--json]
```

Reopens a resolved incident (`POST /incidents/:id/reopen`). Prints `#<id> reopened — <title>`; `--json` prints the returned incident instead. The optional `--note` adds a note to the incident's timeline. The API validates the note (1-1000 characters) and prints its refusal as `error: <message>`. Exit codes: `0` ok, `1` refused by the API or unknown id, `2` missing or non-numeric id or blank note.

```
$ tidepool incidents reopen 1
#1 reopened — Payments failing
$ tidepool incidents reopen 1 --note "regressed on 10%"
#1 reopened — Payments failing
$ tidepool incidents reopen 2
error: incident is not resolved
```

### tidepool incidents tag

```
tidepool incidents tag <id> (<tag...> | --clear | [--add <tag>]... [--remove <tag>]...) [--json]
```

Replaces the incident's tags with the given ones; `--clear` with no tags empties the set. `--add <tag>` and `--remove <tag>` (each may be repeated, and combined) change only the named tags and keep the rest, with one atomic `PATCH /incidents/:id/tags`; adding a present tag or removing an absent one changes nothing, and the 10-tag limit applies to the resulting set. Choosing more than one of the three modes (tags, `--clear`, `--add`/`--remove`), none, a blank tag, or a tag in both `--add` and `--remove` is a usage error (exit 2). The API validates the tags (lower-case, `[a-z0-9:_-]`), so a bad tag prints its message and exits 1. An unknown incident is exit 1. `--json` prints the incident.

```
$ tidepool incidents tag 1 db prod
#1 tags: db, prod
```

### tidepool incidents watch

```
tidepool incidents watch <id> <email...> [--remove] [--json]
```

Adds the given emails to the incident's watchers, or removes them with `--remove`, and prints the resulting list. It reads the incident (`GET /incidents/:id`), then replaces the list (`PUT /incidents/:id/watchers`), so two edits made at the same moment can overwrite each other. Emails are trimmed and compared case-insensitively. Adding an existing watcher or removing one who is not watching changes nothing: no PUT is sent, the list is printed and the exit code is 0. The API validates emails and the 20-watcher limit, so a refusal prints its message and exits 1. An unknown incident is exit 1; a missing id or email is a usage error (exit 2). `--json` prints the incident (the unchanged one on a no-op).

```
$ tidepool incidents watch 1 ann@example.com bo@example.com
#1 watchers: ann@example.com, bo@example.com
```

### tidepool incidents owner

```
tidepool incidents owner <id> (--name <name> --email <email> | --clear) [--json]
```

Sets the incident's owner via `--name` and `--email`, or clears it via `--clear`. Specifying both `--clear` and name/email, or neither, is a usage error (exit 2). Name and email are trimmed; both are required when setting an owner, and blank values are a usage error (exit 2). The API validates the email format, so an invalid email prints its message and exits 1. An unknown incident is exit 1. `--json` prints the incident.

```
$ tidepool incidents owner 1 --name Alice --email alice@example.com
#1 owner: Alice <alice@example.com>
$ tidepool incidents owner 1 --clear
#1 owner: (none)
```

### tidepool incidents edit

```
tidepool incidents edit <id> [--title <t>] [--severity SEV1..SEV4] [--responder <name> | --clear-responder] [--json]
```

Sends `PATCH /incidents/:id` with only the given fields; at least one option is required. Without one, or with both `--responder` and `--clear-responder`, a blank `--title` or `--responder`, or a bad `--severity`, it is a usage error (exit 2) and nothing is sent. `--severity` is case-insensitive; title and responder are trimmed. `--clear-responder` sends `"responder": null`. The API's own validation message is printed with exit 1, and an unknown incident is exit 1. When `TIDEPOOL_USER` is set it is sent as `X-Tidepool-User`, so a severity change is attributed on the timeline. `--json` prints the incident.

```
$ tidepool incidents edit 1 --title "Checkout 500s" --severity sev2
updated #1 SEV2 — Checkout 500s
responder (none)
```

### tidepool incidents note

```
tidepool incidents note <id> <text...|-> [--author <name>] [--json]
```

Adds a note to an incident's timeline. The text is all remaining arguments joined with a space. If the text is `-`, or absent and stdin is not a terminal, the body is read from stdin.

- `--author` sets the author; it defaults to `TIDEPOOL_AUTHOR`. With neither, no author is sent, and the web UI shows the note as `system`.
- `--json` prints the created timeline entry.

A missing or non-numeric id, or empty text, is a usage error (exit 2) before any request. An unknown incident is exit 1.

```
$ tidepool incidents note 1 --author ann disk is full on db-3
added note to #1
time 2026-01-06 10:20:30Z

$ kubectl logs deploy/api --tail 20 | tidepool incidents note 1 -
added note to #1
time 2026-01-06 10:21:02Z
```

### tidepool incidents show

```
tidepool incidents show <id> [--json]
```

Fetches the incident, its timeline and its escalations, and prints a header followed by `Timeline` and `Escalations` sections, each oldest first. Empty sections print `(none)`. `--json` prints `{ incident, timeline, escalations }` as returned by the API. Times are UTC; missing values print `-`. Exit codes: `0` ok, `1` not found (`error: incident <id> not found`) or API error, `2` missing or non-numeric id.

```
$ tidepool incidents show 3
#3 Slow queries
Severity      SEV3
Status        triggered
Service       Search
Responder     Cy Young
Owner         -
Created       2026-01-06 00:00:00Z
Acknowledged  -
Resolved      -

Timeline
  2026-01-06 01:00:00Z  escalation  -  Escalated from Bob Barker to Cy Young after 15 minutes without acknowledgement

Escalations
  2026-01-06 01:00:00Z  Bob Barker -> Cy Young <cy@example.com>
```

### Testing

The CLI is tested with a fake `fetch` per command, plus one e2e suite (`cli/test/e2e.test.ts`) that drives `main()` against the real API app on an in-memory database, with no port or server.
