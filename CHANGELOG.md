# Changelog

Shipped milestones, newest first. Links are the main PRs.

## Unreleased
terraform: new `alb_ssl_policy` variable sets the HTTPS listener SSL policy (default unchanged, `ELBSecurityPolicy-TLS13-1-2-2021-06`).
probe: `probe started` logs `go_version`, the Go version the probe was built with.
terraform: add optional `ingest_retention_days` variable (default 30, 0 turns pruning off, negatives rejected) passed to ingest as `INGEST_RETENTION_DAYS`.
ingest: exits at startup (code 2) if `PAGERDUTY_API_URL` is set and does not start with `http://` or `https://`.
ingest: HEAD /healthz and /metrics answer with the same status and headers as GET and no body (was 501); the 405 `Allow` on those paths is now `GET, HEAD`.
test: unit tests for the incident watchers schema (WATCHER_LIMIT and unknown keys rejected) and replaceWatchers.
test: web/src/transitions.test.ts covers postmortemApplies for every status and severity (true only for resolved SEV1 and SEV2).
test: unit tests for patchTags (api/test/patch-tags.test.ts): adds, removes, ignores an absent tag, refuses past TAG_LIMIT.
test: unit tests for the ISO-8601 timestamp query schema used by the from/to/since fields.
test: api/test/webhook-subscriptions.test.ts covers `toApi` (never returns the secret, parses stored event types) and `generateSecret` (64 hex characters, different on each call).
test: unit tests for the escalation helpers (api/test/escalation-helpers.test.ts): addEscalation stores names and email, listEscalations orders by id (desc is newest first), countEscalations counts one incident.
api: POST /services accepts an optional `escalation_timeout_minutes` (integer 1-1440, same rule as PATCH; default 15) and returns it on the created service.
api: GET /postmortems/:id includes `open_action_items`, the number of the postmortem's action items with status open.
api: GET /services/:id/stats includes `resolved: { last_7_days, last_30_days }`, the service's incidents whose resolved_at falls in each window.
api: GET /webhooks takes `?q=`, keeping subscriptions whose description contains the text case-insensitively (ANDed with the other filters; `X-Total-Count` counts the matches); a blank or repeated `q` is a 400.
api: GET /services takes `?priority=1..5`, keeping services with exactly that priority (ANDed with the other filters; `X-Total-Count` counts the matches); an empty, non-integer, out-of-range or repeated `priority` is a 400.
api: POST /incidents accepts an optional `tags` array, validated and normalized like PUT /incidents/:id/tags (a bad tag is a 400 and no incident is created); the 201 carries the tags.
api: GET /probes accepts `?since=` (ISO-8601 with an offset, inclusive), keeping only the latest per-probe results whose `checked_at` is at or after it; `X-Total-Count` counts the matches; an invalid, offset-less, empty or repeated value is a 400 naming `since`.
api: GET /action-items accepts `q`, a trimmed, case-insensitive substring of the title (ANDed with the other filters; `X-Total-Count` counts the matches); a blank or repeated `q` is a 400.
api: GET /postmortems takes `?q=` (1..200 characters, trimmed), keeping postmortems whose summary contains the text case-insensitively; `X-Total-Count` counts the matches; a blank, over-long or repeated `q` is a 400.
api: GET /postmortems/:id/action-items accepts `?status=open|done` to return only items with that status; `X-Total-Count` counts the filtered items and any other value is a 400.
api: GET /incidents/:id/escalations accepts ?order=asc|desc (default asc; desc is newest first by id); any other, empty or repeated value is a 400 naming `order`, after the 404 check.
terraform: add `alb_drop_invalid_header_fields` variable (default `true`) so the ALB drops HTTP header fields with invalid names or values instead of forwarding them; existing deployments change on their next apply, and `false` restores forwarding.
terraform: new `web_desired_count` variable (default 1, a whole number from 1 to 10) sets the number of web tasks; api and ingest stay at one task (SQLite single writer).
api: test that every operation in openapi.yaml has an operationId and none repeats (missing ones and duplicates are named, since duplicates break client generators).
docs: the README CLI chapter has a `tidepool services` section (list, show, archive and unarchive usage, `--archived`, `--team`, `--search` and `--json`, an example and exit codes); the Service archiving paragraph now points to it.
ingest: GET /healthz (200 and 503) and GET /metrics answer with `Cache-Control: no-store` so a proxy does not cache them; 405, 404 and webhook answers are unchanged.
docs: glossary has a Maintenance window entry covering its states, the 7-day limit, what an active window changes and the endpoints that carry it.
ingest: a webhook whose alerts list holds a non-object element gets 400 "alerts[<i>] must be an object" naming the first bad (0-based) index; other bad shapes keep the old message.
ingest: exits 2 with `startup.failed` (error and `path`) instead of a sqlite3 traceback when the directory of `INGEST_DB_PATH` is missing, not a directory or not writable.
probe: `-interval <seconds>` (>= 1) replaces the config-level `interval_seconds` (per-probe intervals unchanged, kept across SIGHUP reload, checked against timeouts like a config value); `0`, negative or non-integer values exit 2, and `probe started` logs `interval_override`.
ingest: add INGEST_HOST (default `0.0.0.0`, blank counts as unset) to choose the listen address, e.g. `127.0.0.1` behind a sidecar; it must be an IPv4 address (an invalid value exits 2 at startup), and the startup log line gains host.
probe: `-config -` reads the JSON config from stdin (source `stdin`, errors prefixed `stdin:`, empty stdin exits 2); SIGHUP then logs `SIGHUP ignored: config comes from stdin`. A config file named `-` must now be passed as `./-`.
probe: `expected_status` accepts range strings (`"2xx"`, `"200-299"`) alone or in the list beside codes; an invalid range is reported with the other config problems, `-list` shows ranges, and a status mismatch error now ends with the expected set (`unexpected status 503 Service Unavailable (expected 2xx)`).
probe: `-print-config` prints the resolved config (after defaults and the `TIDEPOOL_API_URL` override) as JSON on stdout with header values as `***`, and exits 0; a bad config exits 2 as with `-validate`.
cli: `action-items --team <name>` limits the list to items whose incident's service is owned by that team (sent as `team`, exact case-sensitive match, combined with the other filters); a blank value is a usage error (exit 2).
cli: `webhooks update <id> [--target <url>] [--events <comma list>] [--description <text>] [--service <id|name>|--no-service] [--json]` changes a subscription via PATCH /webhooks/:id (instead of curl); at least one option is required, `--events` replaces the list, and `--service` with `--no-service` exits 2 before any request.
ingest: `webhook.received` logs the Alertmanager payload's `receiver` (cut to 200 characters, `null` if absent or not a string); Grafana and PagerDuty lines are unchanged.
terraform: new `target_group_arns` and `target_group_arn_suffixes` outputs give the web and ingest target groups' ARNs and ARN suffixes by service.
cli: `tidepool completion bash|zsh` prints a shell completion script for command and subcommand names; it needs no API URL, and any other shell is a usage error (exit 2).
api: GET /reports/incidents.csv accepts a repeatable ?tag= filter (incidents carrying any of the given tags; a malformed tag is a 400), and its log line gains tag= before ms=.
cli: `oncall set <team> --people <name,name,...> --start YYYY-MM-DD [--json]` replaces a team's rotation via POST /oncall/:team/rotation (instead of curl); duplicates, empty names and invalid dates exit 2 before any request, an unknown team exits 1 with `error: team <team> not found`.
web: the incident page shows Acknowledged after and Resolved after, the time from creation to each (hidden when the timestamp is missing).
ingest: severity labels major, medium and minor map to SEV2, SEV3 and SEV4 (previously the default severity, with alert.severity_unmapped logged).
web: the new-incident form shows how many characters are left in the Title (200 max) under the field.
web: the Reports page has SEV1 to SEV4 checkboxes that limit the Download CSV link to the ticked severities (none ticked means all); the on-screen reports are not filtered.
web: the Reports page has Last 7 days, Last 30 days and Last 90 days buttons that set From and To to that many UTC days ending today (today included).
probe: `-list` adds a last column with the expected status (`2xx` when unset, else the codes comma-separated).
api: GET /slo accepts `?alerting=true` to return only services with an open budget alert (`X-Total-Count` counts them); any other value is a 400.
web: the SLO page has an Open alerts only checkbox, kept in the URL as `?open_alerts=true`, that hides services without an open budget alert.
cli: `maintenance cancel <id>` asks for confirmation on a terminal; `--yes`/`-y` skips it. Breaking: without a terminal and without `--yes` it exits 2 and does not cancel, so scripts must add `--yes`.
cli: `webhooks deliveries <id> --since <duration|date>` shows only deliveries created at or after a duration ago (30m, 2h, 1d, 1w), a date or an ISO-8601 time.
deploy: terraform `enable_container_insights` (default `true`) turns the ECS cluster's Container Insights off to save CloudWatch cost; when off, the four running-task alarms are not created.
api: GET /tags accepts `?sort=count` (most used first, ties by name) beside the default `?sort=name`; any other value is a 400.
web: the webhook deliveries list shows each delivery's creation time and each attempt's start time in the selected time zone.
web: the incident page has a Responder name field with Set responder and Unassign buttons (sends `responder` in `PATCH /incidents/:id`) and shows the API's validation message.
ingest: `pagerduty.sync_failed` says the PagerDuty token was rejected (rotate `PAGERDUTY_API_TOKEN`) when the sync gets HTTP 401 or 403.
probe: report ok, report failed and report rejected log the duration of the batch POST (`duration=…`).
cli: `export incidents --status triggered|acknowledged|resolved` (repeatable) filters the CSV by status; an unknown value is a usage error (exit 2).
api: GET /oncall/:team/schedule?from=YYYY-MM-DD lists handovers from that date (00:00 UTC) instead of today; an invalid date is a 400.
web: the service page has a Delete service button that asks for confirmation, sends `DELETE /services/:id` and returns to the services list; a service with incidents shows the API's 409 message suggesting archiving.
web: the Notifications page can filter subscriptions by service (`?service_id=<id>`, or `all` for all-services subscriptions), combined with the status filter.
web: the status page refetches status and uptime every 60 seconds while the tab is visible, and the Updated time follows each refresh.
ingest: the `signal` log event on shutdown logs the signal name (`SIGTERM` or `SIGINT`) instead of its number.
cli: `report --service <name|id>` limits the weekly report to one service; an unknown or ambiguous service is a usage error (exit 2).
probe: `probe.up` carries `down_for` (for example `1m30s`), the time since the cycle that logged `probe.down`.
api: GET /teams/:team/channels?q= keeps channels whose name contains the text (case-insensitive, literal); X-Total-Count counts the matches.
api: GET /action-items/:id sends a weak ETag and answers a matching If-None-Match with a bodiless 304 that keeps no-store and nosniff.
web: the team Channels page has an Added column with each channel's creation time in the selected time zone.
api: GET /teams/:team/channels/:channelId sends X-Content-Type-Options: nosniff on every response.
terraform: add optional `pagerduty_api_token_secret_arn` variable to pass `PAGERDUTY_API_TOKEN` to ingest from Secrets Manager.
cli: `postmortem list [--state draft|in_review|published] [--json]` lists postmortems (incident, state, created) newest first; an invalid `--state` is a usage error.
api: GET /webhooks/:id/deliveries accepts `until` (inclusive upper bound on created_at, same format as `since`); `until` before `since` is a 400.
api: the `rate_limited` log line includes the request `method` beside `ip`, `path` and `limit`.
probe: a reset connection, no route to host or unreachable network shows "connection reset", "host unreachable" or "network unreachable" instead of the raw Go error; the original stays in the logged `err_detail`.
web: the service page has an Error budget alerts section listing the newest 10 alerts with trigger time, burn rate and Open/Resolved.
api: GET /maintenance?q= keeps windows whose title contains the text (case-insensitive, literal); X-Total-Count counts the matches.
ingest: `http.request` log lines carry `user_agent` (the caller's User-Agent, cut to 200 characters, `null` if absent).
api: GET /oncall logs `oncall.listed count=<n>` (teams returned) on each 200; replaces the `oncall.list` line.
api: GET /action-items/:id includes overdue.
cli: `action-items --done` lists completed action items instead of open ones, with the same filters and formats; with `--overdue` it is a usage error.
api: POST /probes/results rejects a url over 2000 characters with a 400 naming the item.
api: POST /incidents/:id/timeline sends Location: /incidents/<id>/timeline with the 201.
ingest: `/metrics` has `ingest_webhooks_rejected_total{source,reason}`, counting every rejected webhook (the `webhook.rejected` log line).
docs: glossary has an On-call rotation entry covering team and service rotations and the endpoints that carry them.
web: the services list keeps "Show archived" in the URL as `?archived=true`, so it survives a reload and coming back from a service page.
api: GET /services/:id/stats includes last_incident_at (created_at of the newest incident, null when the service has none).
docs: glossary has a Postmortem entry covering its states (draft, in_review, published) and the endpoints that carry them.
cli: `timeline <id> --kind <kind>` shows only entries of that kind (note, status_change, escalation, notification); any other value is a usage error.
probe: optional top-level `timeout_seconds` (default 5) is the timeout of every probe without its own; validated like the per-probe value.
api: POST /incidents/:id/public-updates sends `Location: /incidents/<id>/public-updates` (the list it joined) with the 201; none on an error response.
web: postmortem page action item rows have a Mark done / Reopen button next to Delete.
api: `PATCH /incidents/:id/tags` adds and removes the named tags (`{add?, remove?}`) and keeps the rest.
cli: `incidents tag <id> --add <tag> --remove <tag>` changes only the named tags (repeatable; cannot be mixed with positional tags or `--clear`).
terraform: `probe_log_format` variable (`text` or `json`, default `text`) sets the probe task's `PROBE_LOG_FORMAT`.
api: POST /services takes an optional priority (1-5, default 3).
api: GET /incidents/:id includes postmortem_id (null when the incident has no postmortem).
web: action items page has a Team filter (`GET /action-items?team=`, options from the services' owner teams, kept in the URL as `?team=`, combined with the other filters).
ingest: POST /healthz and /metrics 405 body now says "method not allowed" (was "not found").
probe: config loading fails (exit 2) when anything other than whitespace follows the config JSON object, for the file and `PROBE_CONFIG_JSON`; the error gives the byte offset, not the trailing text.
web: incidents list has a title search box (`GET /incidents?q=`, term kept in the URL as `?q=`, applied 250 ms after typing stops, combined with the other filters).
cli: `incidents list --search <text>` keeps incidents whose title contains the text (case-insensitive, sent to the API as `q`; combines with the other filters).
api: GET /incidents adds optional ?watcher=<email> (trimmed, case-insensitive exact match on the watcher list, combines with the other filters; blank, repeated or over 254 characters is a 400 naming `watcher`).
probe: add optional per-probe `body_not_contains` to fail when the response body contains a forbidden string (case-sensitive, first 1 MiB only); cannot be used with method HEAD.
cli: `incidents list --until <date|duration e.g. 7d>` filters incidents created at or before a cutoff (complementary to `--since`; rejects if `--until` is earlier than `--since`).
cli: slo --team <name> filters by owner team.
web: service detail page shows SLO availability, error budget used and remaining for the last 30 days (new Availability and error budget section fed by GET /services/:id/slo).
cli: `services create <name> --team <team>` creates a service and prints its id and name; a 409 name conflict exits 1 with the API message.
web: filter the SLO page by owner team (Team select, kept in URL as ?team=, sends team to GET /slo; unknown team in URL is ignored).
web: incidents list auto-refetches the first page every 30 seconds while the tab is visible; appended Load more pages remain and are de-duplicated by id.
web: add an action item from the postmortem page (title, owner email, due date form; calls POST /postmortems/:id/action-items and shows the new item without reload).
web: add create-service form on the services page (name, owner team); posts to POST /services, shows API validation messages and 409 conflicts, adds the new service to the list on success.
web: incident detail page adds an Edit button for incident title and severity (sends PATCH /incidents/:id, shows validation messages).
api: GET /incidents/:id/export includes sorted `watchers` array (top-level, `[]` when none) and renders `- Watchers:` line in Markdown export (sorted, `—` when none).
api: startup log line includes the build version (e.g., `tidepool api listening on :3000 version=0.1.0`).
api: GET /public/uptime adds optional ?service_id= (positive integer, not repeated, else 400 `invalid request`); returns only that service, entry identical to the unfiltered one, `services: []` (with `days` still returned) if the id is unknown or archived.
api: GET /oncall/:team/schedule lists the next N (1-12, default 4) upcoming on-call handovers as an array of {person, starts_at, ends_at} with ISO-8601 UTC timestamps.
api: GET /incidents/:id/timeline accepts ?kind= (note, status_change, escalation, notification) to filter entries; unknown values are rejected with a 400; X-Total-Count counts filtered entries.
api: GET /webhooks logs `webhooks.listed` with count and query filters (service_id, paused, event_type only when given; never URLs or secrets).
api: POST /services and PATCH /services/:id refuse service names containing CR, LF, U+2028 or U+2029 with a 400 `invalid request`.
api: PATCH /incidents/:id/owner caps owner name at 100 characters and email at 254 characters (after trimming); a name or email over the limit is a 400 `invalid request`.
api: POST /probes/results rejects latency_ms above 600000 with a 400.
api: GET /metrics accepts ?days= (1-90) as the window length when from is absent, default 30; days with from is a 400.
api: POST /webhooks and PATCH /webhooks/:id trim leading and trailing whitespace from `description`; the 200-character limit applies after trimming.
api: GET /maintenance/overlaps sends X-Total-Count with the number of overlapping windows on 200, absent on 400.
ingest: unit tests for the Store (record_open, get, mark_resolved, count, count_open, re-opening a resolved fingerprint, a second Store on the same file).
terraform: efs_enable_backup (default true) enables EFS automatic backups via aws_efs_backup_policy; set false to skip.
api: GET /health sends Cache-Control: no-store on every response (200).
api: GET /services/:id sends Cache-Control: no-store on every response (200, 404).
api: GET /services/:id/incidents takes an optional ?offset= (0-10000).
cli: add unit tests for parseDuration and formatDuration (the ms parser/formatter behind --timeout); test-only, no behaviour change.
api: GET /tags sends a weak ETag and answers a matching If-None-Match with 304 (never on a 400).
web: add unit tests for SeverityBadge, StatusBadge (incident and service), MaintenanceStateBadge, DeliveryStatusBadge and TagChips (text, class names, TagChips renders nothing for an empty list).
terraform: add ingest_log_level (debug, info, warning, error; default info), passed to ingest as INGEST_LOG_LEVEL.
terraform: alarm <name>-elb-5xx fires on HTTPCode_ELB_5XX_Count >= alarm_5xx_threshold in 5 minutes (ALB-generated 5xx, e.g. no reachable target); alarm count is now eleven.
docs: CONTRIBUTING lists the local commands for the terraform and docs CI checks (terraform fmt/init/validate in deploy/terraform and examples/basic; bash scripts/docs-lint.sh).
docs: add a glossary entry for severity (SEV1 to SEV4: what each level does and the endpoints and fields that carry it).
docs: RUNBOOK gains failure mode 7, Budget alert firing (confirm with /services/:id/alerts and /slo, check maintenance windows and open incidents, how the alert resolves).
ingest: GET /healthz includes the ingest version (the package __version__) in the body, on 200 and 503.
ingest: oversized (413) and invalid-Content-Length (400) webhooks are logged as webhook.rejected (warning; source, reason=body_too_large or invalid_content_length) beside the response.
api: GET /reports/incidents.csv accepts a repeatable ?status= filter (triggered, acknowledged, resolved; values ORed; unknown value is a 400), and its log line gains status= before ms=.
ingest: webhook bodies that are valid JSON but have no alerts array (or are not a PagerDuty v3 event) are logged as webhook.rejected (warning; source, reason=bad_shape) beside the 400.
ingest: new incidents are tagged `source:alertmanager`, `source:grafana` or `source:pagerduty` via PUT /incidents/:id/tags; a failure is best-effort and logs `incident.tag_failed`.
probe: an API 429 keeps the buffered batch and retries next tick (logs `report failed retry=true status=429`, and `-once` counts it as a reporting failure like 5xx); other 4xx still drop the batch.
ingest: INGEST_MAX_BODY_BYTES sets the request-body limit above which webhooks get 413 (default 1048576); a zero, negative or non-numeric value exits 2 at startup.
ingest: add the alert's generatorURL as a `Source: <url>` line to the first timeline note (also when there is no description); the 2000-character limit covers the whole note and the description is shortened to keep the link.
probe: read PROBE_LOG_FORMAT from the environment when -log-format is not given (flag beats env beats default text); an invalid value exits 2 with "probe: PROBE_LOG_FORMAT: invalid value".
probe: `-list` prints one tab-separated line per probe (name, service_id, method, url, interval, timeout) and exits 0 without probing; header values are never printed and a bad config exits 2 as with `-validate`.
probe: read PROBE_MAX_BUFFER from the environment when -max-buffer is not given (flag beats env beats default); an unparseable value exits 2 with "probe: PROBE_MAX_BUFFER: invalid value", and a value below 1 fails the same >= 1 check as the flag.
probe: logs `probe.slow` (Warn) when a passing check takes over 80% of its timeout; fields probe, latency_ms, timeout_seconds.
cli: `postmortem create <incident id>` creates a postmortem through POST /incidents/:id/postmortem and prints `Created postmortem #<id> for incident #<n> (draft)` (`--json` prints the postmortem); a 404 or 409 exits 1 with the API message, including the SEV3/SEV4 409.
cli: `action-items --service <name|id>` limits the list to one service (sent as `service_id`); an unknown service exits 1.
probe: optional per-probe `max_latency_ms` (1 up to the timeout in ms) fails an up response slower than the limit with `latency <n>ms exceeds max_latency_ms <m>`, retried like any failure.
probe: optional per-probe `min_cert_days` (1-365, https URLs only) fails the check with `tls: certificate expires in <n> days` when the leaf certificate expires sooner; retried like any failure; rejected at config load on non-https URLs.
probe: PROBE_DRY_RUN (true or false) sets -dry-run when the flag is not given; any other value exits 2.
cli: `incidents resolve --note <text>` adds a timeline note (1-1000 characters after trimming) when resolving; a blank note is a usage error.
web: the incident timeline note field caps text to 2000 characters with a live counter showing characters remaining.
cli: `status --days <n>` (1-90) sends ?days= to GET /public/uptime; the UPTIME heading and the detail line show the returned window, and an out-of-range or non-integer value is a usage error (exit 2).
web: the incidents page has a Clear filters button (shown when any filter is active) to reset all filters and return to the full list.
web: load errors show a Retry button that re-runs the failed request.
web: the services list links each owner team to its channels page.
cli: `action-items done <id>` and `action-items reopen <id>` set an action item's status through PATCH /action-items/:id and print `#<id> done|reopened — <title>` (`--json` prints the item); an unknown id exits 1 naming it.
cli: `incidents edit <id>` changes an incident's title, severity or responder (`--title`, `--severity`, `--responder`, `--clear-responder`, `--json`); at least one option is required.
cli: `tags [--json]` lists the tags in use with their incident counts, sorted by tag; prints `no tags` when there are none.
web: the incidents list has From and To UTC-day inputs, kept in the URL as ?from= and ?to= and sent as created_after and created_before.
web: the Notifications page heading hierarchy is correct (h1 to h2, no skip to h3) for screen reader navigation.
cli: `services update <name|id>` changes a service's name, team, priority, SLO or escalation timeout (`--name`, `--team`, `--priority`, `--slo`, `--escalation-timeout`, `--json`); at least one option is required.
web: the incidents list has From and To UTC-day inputs, kept in the URL as ?from= and ?to= and sent as created_after and created_before.
web: the incident detail timeline has a "Notes only" checkbox that hides entries that are not notes; it is not kept in the URL.
web: the service page has a Recent incidents section listing its newest 5 incidents (title link, severity, status).
api: GET /reports/incidents.csv takes include_loadtest (true/false, else 400) and now leaves out `loadtest-` services by default, like the other reports; pass include_loadtest=true to keep them (the default output changed, including for `tidepool export incidents`).
web: the Reports page has an "Include load-test services" checkbox that sends include_loadtest=true on the response-times and volume requests and the CSV link.
api: GET /metrics sends Cache-Control: no-store on every response (200, 400, 404).
web: the incidents list has a Responder select, kept in the URL as ?responder= and sent to the API; it excludes "Unassigned only".
web: Delete button per action item on the postmortem page (confirm, then DELETE /action-items/:id).
api: GET /reports/incidents.csv sends Cache-Control: no-store on every response (200, 400).
web: the status page has an "Uptime range" select (30 / 90 days) that sends ?days= to GET /public/uptime; the choice is kept in the URL as ?days=30 and 90 is the default.
web: the SLO page has a "Sort by" select (Name, Least budget left), kept in the URL as ?sort=budget.
web: the services list has sortable Name and Priority headers (ascending, descending, then id order), kept in the URL as ?sort=name|priority&dir=asc|desc.
api: GET /oncall, /oncall/:team and /oncall/:team/next send X-Content-Type-Options: nosniff on every response (200, 304, 404).
api: POST /webhooks sends Location: /webhooks/<id> with the 201.
web: the service page has an Edit form to rename a service and change its owner team; a taken name shows "service name already in use".
web: the incident page has an owner form (name, email) with Set owner and Clear owner buttons calling PATCH /incidents/:id/owner and showing the API validation message.
web: the service page has an Edit settings form for priority, SLO target (90-99.999) and escalation timeout (1-1440 min); it sends PATCH /services/:id with the changed fields and shows the API's validation messages.
api: GET /webhooks and GET /webhooks/:id send X-Content-Type-Options: nosniff on every response (200, 400, 404).
api: POST /teams/:team/channels sends `Location: /teams/<team>/channels/<id>` (team URL-encoded) with the 201.
api: GET /public/incidents accepts ?limit= (1-100), returning only the newest N incidents; anything else, or a repeat, is a 400 `invalid request` naming `limit`.
api: PUT /services/:id/rotation rejects a person name over 100 characters and an email over 254 (after trimming) with 400 `invalid request`.
api: POST /postmortems/:id/action-items sends Location: /action-items/<id> with the 201.
api: GET /reports/weekly sends Cache-Control: no-store on every response (200, 400).
api: POST /services and PATCH /services/:id answer 415 unsupported media type for a non-JSON Content-Type.
api: GET /reports/weekly accepts ?service_id= (positive integer) limiting response times, volume, SLO rows and action items, ANDed with team; an unknown service is a 404 `service <id> not found`, and the response echoes `service_id`.
api: POST /incidents/:id/postmortem sends Location: /postmortems/<id> with the 201 (none on error responses).
api: GET /action-items/summary accepts ?team= (owner team of the incident's service, exact match, ANDed with service_id); an unknown team gives an empty list and a blank one is a 400.
api: GET /postmortems accepts ?team= (owner team of the incident's service, exact match, ANDed with the other filters); an unknown team gives an empty list and a blank one is a 400.
api: GET /probes accepts ?ok=true|false, returning only the latest results whose ok matches (combines with service_id; anything else, or a repeat, is a 400).
api: GET /probes accepts ?probe=<name>, returning only the latest results of the probe with that exact (case-sensitive) name (combines with service_id and ok; an empty value, or a repeat, is a 400).
api: GET /services answers 400 `invalid request` naming `archived` for an `?archived=` other than `true` or `false`, instead of treating it as false.
api: GET /probes sends X-Total-Count on a 200, the number of latest results returned (after any service_id filter).
api: GET /public/status, /public/incidents and /public/uptime send X-Content-Type-Options: nosniff on every response (200, 304, 400).
api: POST /incidents/:id/timeline stores X-Tidepool-User as the author when the body has none (a body author wins; over 100 characters is a 400).
api: GET /reports/volume and GET /reports/response-times send Cache-Control: no-store on every response (200, 400).
api: GET /metrics logs one `metrics.listed` line per 200 with the window, service_id (or -), services count and ms.
api: GET /incidents accepts ?q=, a trimmed, case-insensitive title substring search that combines with the other filters; X-Total-Count counts the matches and a blank q is a 400.
api: GET /probes sends X-Content-Type-Options: nosniff on every response (200, 400).
api: action item owner_email is capped at 254 characters after trimming on create and edit (400 invalid request naming owner_email).
api: POST /oncall/:team/rotation caps each person name at 100 characters after trimming (400 invalid request naming the people index).
api: GET /public/uptime sends a weak ETag and answers a matching If-None-Match with a bodiless 304 (Cache-Control: no-store on both).
api: GET /services accepts ?limit= (1-100) and ?offset= (0-10000) and sends X-Total-Count, the count before paging.
api: POST /webhooks and PATCH /webhooks/:id answer 409 `subscription already exists` (with the existing id) when another subscription has the same url and service_id.
api: POST /incidents answers 415 unsupported media type for a non-JSON Content-Type.
api: GET /services/:id/incidents sends Cache-Control: no-store on every response (200, 400, 404).
api: GET /services sends Cache-Control: no-store on every response (200, 304, 400).
api: GET /healthz/ping sends Cache-Control: no-store (GET and HEAD).
api: GET /tags accepts ?q=, a case-insensitive prefix filter (blank ignored, repeated is a 400).
api: GET /webhooks sends X-Total-Count, the number of subscriptions matching the filters.
api: GET /oncall sends a weak ETag and answers a matching If-None-Match with a bodiless 304 (Cache-Control: no-store on both).
api: GET /services/:id/rotation and GET /services/:id/on-call send Cache-Control: no-store on every response (200, 404).
api: GET /services/:id/stats sends Cache-Control: no-store on every response, 200 and 404.
api: GET /public/status sends a weak ETag over the services (not generated_at) and answers a matching If-None-Match with a bodiless 304 that keeps no-store and same-origin.
web: the incidents page has a New incident button that opens a form (service, title, severity) to create an incident; on success it opens the new incident.
web: the action items page has an Owner filter (dropdown of owners, kept in the URL as ?owner=; an invalid value is ignored and still sent to the API).
web: channels can be renamed in place on the Channels page.
web: the incident detail page has a Reopen button for resolved incidents, which reopens them to triggered status.
web: the incident detail page shows who acknowledged and resolved each incident, next to the timestamps (when the information is available).
ingest: add INGEST_LOG_LEVEL (debug, info, warning, error) to control log verbosity; default info.
web: unknown URLs show a 'Page not found' message with a link back to incidents (inside the layout with the nav bar).
web: the action items page has a Service filter (dropdown of services, kept in the URL as ?service_id=; an invalid value is ignored).
web: the services list has a search box (name, case-insensitive), kept in the URL as `?q=` and sent to GET /services?q=.
web: the services list has an "Owner team" filter, kept in the URL as `?team=`.
web: the incident detail page lists the incident's public updates (newest first) and has a form (status + message, up to 280 characters) to post a new one.
web: every page with the nav bar has a 'Skip to content' link, shown on keyboard focus as the first tab stop, that jumps past the nav to the main area.
ingest: acknowledge and resolve calls send X-Tidepool-User: ingest header so alert-driven auto-ack and auto-resolve are recorded with actor "ingest".
web: the public status page shows 'Updated <time>' from `generated_at`, in the visitor's chosen time zone; it is hidden when the value is missing or invalid.
web: the incidents page shows how many incidents match the filters, from the X-Total-Count header (hidden when the header is missing or invalid).
web: the service page shows open incident counts (total and per severity) and when the last incident was resolved, from GET /services/:id/stats.
web: the postmortem page lists its action items (title, owner, due date, status; overdue ones are marked).
ingest: collapse whitespace runs (line breaks, tabs, multiple spaces) in alert summaries and alertnames to single spaces in incident titles, so multi-line summaries no longer break the incident list and CSV export.
web: add unit tests for the status banner's worst-status rule (`overallStatus`).
ingest: invalid JSON webhook bodies are logged as `webhook.rejected` (warning; `source`, `reason=invalid_json`) beside the 400.
ingest: `GET /healthz` body includes `open_fingerprints`, the number of fingerprints in state open.
ingest: log `alert.ignored reason=service_archived` with `service_id` when an alert's service is archived, instead of the generic `api_rejected`.
web: the postmortem edit form caps summary, impact and root cause at 10000 characters (the API limit) and shows a characters-remaining counter under each.
web: the incident page's Acknowledge has an optional 'Note (optional)' field; the note is sent with the acknowledge request and added to the timeline after the status change.
ingest: reject INGEST_PORT outside 1-65535 at startup with a clear error instead of failing later with a socket error.
web: responders can edit an incident's tags on its detail page (add and remove, then Save tags); the API's validation message is shown on error.
ingest: alert status is matched case-insensitively (`Firing`, `RESOLVED`, `Acknowledged`), so those alerts are no longer dropped as `bad_status`; the `webhook.received` counts follow.
test: add unit tests for the incident cursor encode/decode (round trips, malformed, truncated and tampered cursors).
docs: the README's `PATCH /incidents/:id` entry lists the accepted fields (`title`, `severity`, `responder`), the deprecated `assignee` alias, and that `status`, `id` and timestamps are rejected.
docs: document `GET /healthz/ping` in the README endpoint list.
api: the postmortem in-flight PATCH vs publish test waits for the body read to start instead of sleeping 10 ms, so it no longer flakes on slow runners.
docs: document `tidepool report` in the README (options, output and exit codes).
web: the incidents list has a Sort select (Newest first / Oldest first); oldest first is kept in the URL as `order=asc` and applies to Load more.
web: the Channels page has a kind filter (All, Email, Slack), kept in the URL as `?kind=`.
ingest: the PagerDuty sync no longer creates Tidepool services for disabled PagerDuty services; it counts them as `skipped_disabled` in the `pagerduty.sync_done` log line.
ingest: add INGEST_API_TIMEOUT_SECONDS (default 10) to set the timeout for calls to the Tidepool API.
ingest: webhook URLs with query strings (e.g., `/webhooks/alertmanager?team=pay`) now route correctly; query strings are ignored when routing.
terraform: new output `alb_zone_id` (ALB hosted zone ID) beside `alb_dns_name`, for Route 53 alias records.
terraform: alarms `<name>-api-cpu` and `<name>-api-memory` fire when api CPU or memory averages 80% or more for 5 minutes (`alarm_api_cpu_percent`, `alarm_api_memory_percent`).
probe: the `config reloaded` log line lists the names of added, removed and changed probes (`added_names`, `removed_names`, `changed_names`) beside the counts.
probe: add `-max-buffer` (default 1000, must be >= 1) to size the in-memory result buffer kept while the API is unreachable.
deploy: add `alb_idle_timeout` terraform variable (default 60, seconds) to set the ALB idle timeout.
web: the service page's Maintenance section has an Edit button on scheduled windows to change their title, description and times in place instead of cancelling and recreating them.
web: the Reports page has a Service filter (single select, combined with Team) that applies to response times, weekly volume and the CSV download.
probe: each probe can set `retries` (0-10) to override `-retries`/`PROBE_RETRIES` for that probe.
probe: add `-log-level` (debug, info, warn, error; default info).
probe: add `-concurrency` (default 10, also `PROBE_CONCURRENCY`) to cap how many checks run in parallel per cycle; large configs no longer open every connection at once.
probe: TLS and DNS failures report short error texts such as `tls: certificate expired` and `dns: no such host`; the `probe.down` log line carries the original Go error as `err_detail`.
probe: add `-validate` flag to check the config and exit 0 (valid) or 2 (invalid) without probing.
probe: add `-log-format` (text, json; default text) so probe logs can be emitted as JSON like the API and ingest.
cli: report --week <YYYY-Www> runs the weekly report for an ISO week; it cannot be combined with --from/--to.
probe: each probe can set `headers`, a map of request headers (including `Host`) for endpoints behind a virtual host or token check; values are never logged.
probe: optional per-probe `max_redirects` (default 5, range 0-20); `0` makes any redirect a failure.
probe: add `-fail-on-down` flag; with `-once`, exit 1 if any check is still failing after its retries.
ingest: acknowledge the matching Tidepool incident on PagerDuty `incident.acknowledged` events (add the event to the PagerDuty webhook subscription).
ingest: `incident.opened` and `incident.resolved` log lines carry `source` (alertmanager, grafana or pagerduty); on resolve it is the source of the resolving webhook.
ingest: `webhook.received` logs `firing` and `resolved` counts next to the `alerts` total.
ingest: when an alert auto-resolves an incident, the timeline gets a note naming the source and fingerprint, such as 'Resolved by Alertmanager alert <fingerprint>'.
probe: reject probe URLs containing credentials (userinfo) at config load.
ingest: severity labels sev1-sev4 and p1-p4 map to SEV1-SEV4 (previously SEV3); unrecognised labels log `alert.severity_unmapped`.
cli: global `--timeout <dur>` (default 30s, also `TIDEPOOL_TIMEOUT`; `0` disables) limits each API request and fails with a clear error on timeout.
ingest: send User-Agent: tidepool-ingest/<version> on Tidepool API and PagerDuty requests.
probe: each result in `-json` output includes an `attempts` field (not sent to the API) showing how many checks ran: 1 for no retry, higher after retries.
probe: log `probe.down` and `probe.up` on probe state changes so the start time of a failing endpoint can be found in the log without diffing cycle counts.
ingest: `alert.ignored` with `reason=no_service` now logs the alert's `service` and `tidepool_service_id` label values.
probe: add `-version` flag to print the probe version and exit, and log version on startup.
probe: add `-report-timeout` flag (default 10s) and `PROBE_REPORT_TIMEOUT` env to change the time limit for reporting a batch to the API.
ingest: 405 responses carry an `Allow` header (`POST` on webhook paths, `GET` on `/healthz` and `/metrics`, empty on unknown paths).
ingest: exits at startup if `TIDEPOOL_API_URL` does not start with `http://` or `https://`.
cli: `incidents watch <id> <email...> [--remove] [--json]` adds or removes incident watchers and prints the resulting list.
terraform: add optional `api_retention_days` variable (default 365) passed to the api as `TIDEPOOL_RETENTION_DAYS`; lowering it prunes resolved incidents irreversibly at api startup.
cli: `webhooks ping <id> [--json]` sends a test ping and prints the status code and duration; exits 1 if the delivery fails.
probe: each probe can set `method` to `GET` (default) or `HEAD`.
cli: tidepool oncall --all lists every team's current on-call person and shift end.
cli: `timeline <id> --json` prints the timeline entries as JSON.
cli: `maintenance edit <id> [--title <t>] [--start <iso>] [--end <iso>] [--description <d>] [--json]` changes a scheduled window in place instead of cancelling and recreating it.
cli: unit tests for the date parser (parseWhen, parseOptionalWhen).
terraform: new `enable_execute_command` variable (default false) turns on ECS Exec for all services and adds ssmmessages permissions to the task roles.
cli: services list --team <name> shows only that team's services (exact, case-sensitive match).
cli: services list --search <text> shows only services whose name contains the text (case-insensitive substring, combines with --team and --archived; blank text is a usage error).
cli: incidents list --limit <n> stops fetching after the n newest incidents.
cli: `incidents create --service --severity --title [--responder]` creates an incident and prints it.
ingest: add tests for the 413 (body over 1 MiB) and 400 (invalid Content-Length) answers.
terraform: optional `alb_access_logs_bucket` (and `alb_access_logs_prefix`) variable turns on ALB access logs to an existing S3 bucket; off by default.
web: the incident page has a 'Download Markdown' link that downloads the incident's Markdown export.
web: the Notifications page can be filtered by All, Active or Paused subscriptions, kept in the URL as `?status=`.
cli: tidepool channels list accepts --kind email|slack to list only one kind of channel.
web: the incidents list has an 'Unassigned only' checkbox, kept in the URL.
web: the webhook delivery log can be filtered by event type (including webhook.ping), combined with the status filter.
web: each page sets its own browser tab title, such as "Incident #42 · Tidepool".
web: the service page shows the SLO target and escalation timeout.
web: the incident page shows the owner's name and email.
web: done action items show a Reopen button that sets them back to open.
api: GET /reports/volume logs `ms=<whole ms>` (request duration) at the end of its log line.
web: the service name on the incident detail page links to its service page.
api: POST /incidents logs `incident.severity_cap_bypassed incident=… service=… severity=… window=…` when force_severity skips the maintenance cap.
api: POST, PATCH and DELETE on /services log `service.created`, `service.updated` (changed field names only) and `service.deleted` with the service id.
api: exits at startup with status 1 and a message when `PORT` is not an integer from 1 to 65535 (an empty `PORT` is now rejected too).
api: channel responses include updated_at.
api: POST /incidents/:id/timeline logs `incident.timeline_note_added` with the incident id and note length (never the text).
api: POST /oncall/:team/rotation rejects duplicate people (case-insensitive) with a 400.
api: GET /reports/response-times accepts `?days=` (1..90, default 30) for the window length when `from` is absent, as /reports/volume does.
api: GET /slo leaves out archived services, and X-Total-Count no longer counts them.
api: GET /incidents/:id/export includes escalations (oldest first, [] when none) in JSON and an Escalations section in Markdown.
api: add `DELETE /services/:id/rotation` to remove a service's rotation (204; 404 when none); incidents fall back to the team rotation.
api: POST /services/:id/maintenance sends `Location: /maintenance/<id>` with the 201.
api: `PUT /incidents/:id/watchers` adds a timeline note listing the watchers added and removed when the list changes.
probe: read `PROBE_RETRIES` and `PROBE_RETRY_BASE` from env when `-retries`/`-retry-base` are not given.
probe: send `User-Agent: tidepool-probe/<version>` on checks and reports instead of Go's default.
ingest: add `INGEST_SERVICES_CACHE_SECONDS` (default 60, `0` turns it off) to set how long the service list used for name matching is cached.
probe: log a warning at startup and on reload for each probe whose interval exceeds the API's 180s freshness window.
probe: add optional per-probe `body_contains`; a check fails when the first 1 MiB of the response body does not contain the string (case-sensitive).
probe: `expected_status` accepts a list of codes (e.g. `[200, 204]`) as well as a single code.
ingest: add `GET /metrics` (Prometheus text) with per-source processed, ignored and failed alert counters.
probe: warn at config load and reload (`duplicate probe url`) when two probes for one service check the same URL.
ingest: post a new alert's `description` annotation as the first timeline note of the incident it opens.
cli: add `--include-loadtest` to `tidepool report` to include `loadtest-` services in the weekly report.
cli: add `tidepool slo <service> --alerts` to list a service's budget alerts, newest first.
cli: add `tidepool channels rename --team <name> <id> <new name>` to rename a notification channel.
cli: add `tidepool webhooks delete` subcommand to remove a webhook subscription, with confirmation prompt unless `--yes` is passed.
cli: send TIDEPOOL_USER as the acting user on `incidents ack` and `incidents resolve`.
cli: add `tidepool maintenance overlaps --from --to` subcommand to view which maintenance windows overlap a given time slot, optionally filtering by service.
cli: add `tidepool incidents owner` subcommand to set an incident's owner via `--name` and `--email`, or clear it via `--clear`.
cli: add --owner option to incidents list command to filter incidents by owner email.
cli: add `tidepool services show` subcommand to display service details and open incident statistics.
cli: add --limit <n> to tidepool timeline
cli: add `tidepool incidents reopen` subcommand to reopen resolved incidents, optionally with a note.
terraform: add optional api_rate_limit_max variable for configurable API rate limit (default 100 requests/min per client IP).
terraform: add configurable web health check path variable (web_health_check_path, default `/`) to match ingest health check path.
terraform: add CloudWatch alarm for web target group TargetResponseTime
terraform: add optional secret_key_secret_arn variable to pass TIDEPOOL_SECRET_KEY to api from Secrets Manager.
terraform: add optional pagerduty_webhook_secret_arn variable to pass PAGERDUTY_WEBHOOK_SECRET to ingest from Secrets Manager.
deploy: add alb_deletion_protection terraform variable (default true) to prevent accidental ALB deletion.
deploy: add optional log_kms_key_id variable for encrypting CloudWatch log groups with customer-managed KMS keys.
api: add unit tests for weak ETag helpers (etagMatches, weakEtag) covering format, determinism, weak vs strong tag comparison, comma-separated lists, empty entries, and round-trip verification.
web: add unit tests for BudgetBar component covering edge cases (zero total, exhausted, over budget).
api: test that retention prunes an incident that has tags and removes its tags via cascade.
test: probe -once exits 0 when the API answers 4xx
docs: add README section for CLI `tidepool webhooks` command (list, create, pause, resume, deliveries, redeliver).
docs: document POST /oncall/:team/rotation body fields (people and rotation_start) and replace semantics in README.
api: add unit tests for echoRequestId middleware to cover accepted and rejected request-id cases (length bounds, printable ASCII range, non-printable characters).
test: escalation-notify tests wait on notification sends instead of fixed timers
api: GET /public/incidents logs duration_ms (whole ms) on its public.incidents line, like /public/uptime.
docs: expand PATCH /incidents/:id/owner documentation in README to describe the {name, email} body schema, validation rules, and null-to-clear behavior.
api: GET /reports/incidents.csv logs the request duration in ms as the last field on successful requests.
api: document the optional X-Tidepool-User header on acknowledge, resolve and reopen in openapi.yaml.
docs: document `tidepool postmortem` in the README (usage, example and exit codes).
docs: correct GET /oncall endpoint description in README to reflect that it returns the current on-call person per team, not a list of rotations.
docs: document `tidepool import` in the README (usage, behavior and exit codes).
api: PUT /services/:id/rotation logs `service.rotation.saved id=<id> people=<count>` when the rotation is saved, so rotation changes can be traced.
api: unhandled errors log `unhandled_error method=<M> path=<pattern>` before the stack trace, so error logs name the failing request and aid alerting on error patterns.
api: GET /metrics uses the app's injected clock for its default range, allowing tests and replays to pin the time window (like other routes already do).
api: PATCH /incidents/:id logs `incident.updated incident=<id> fields=<field,names>` on 200 when fields change (title, severity, responder), and never logs values or no-op requests.
api: GET /teams/:team/channels now answers 404 `team <name> not found` for an unknown team (no service has that owner team) instead of an empty list.
api: graceful shutdown on SIGTERM/SIGINT stops accepting new requests, drains in-flight requests, closes workers and database, then exits (SHUTDOWN_TIMEOUT_MS env var, default 8000ms).
api: POST /incidents/:id/resolve logs `incident.resolved incident=<id> by=<actor|none>` with the incident ID and actor (or `none`), so on-call can trace who closed it.
api: GET /webhooks/:id/deliveries/:deliveryId includes the stored event payload as event.payload (parsed JSON, the raw string if not valid JSON); the list and redeliver are unchanged.
api: GET /incidents/:id includes `service_name` (the incident's service name); the other single-incident routes carry it too.
api: GET /healthz includes the API version (from api/package.json) in the body, on 200 and 503.
api: send RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset headers on every rate-limited response (including 429, 404 and 500; health paths exempt).
api: GET /public/uptime accepts ?days= (1-90, default 90) for a shorter window; an invalid value is a 400.
api: POST /probes/results rejects the whole batch with 400 if any `checked_at` is more than 5 minutes after server time (naming the offending item in the issues).
api: GET /action-items/summary answers a 400 naming any unknown query parameter instead of ignoring it.
api: POST /oncall/:team/rotation answers 404 `team <name> not found` when no service has that owner team.
api: POST /oncall/:team/rotation logs the team and number of people when the rotation is saved.
api: POST /services/:id/maintenance answers 409 `service <id> is archived` for an archived service (checked after the 404, before the body); existing windows can still be edited and canceled.
api: POST /incidents/:id/reopen takes an optional `note` (1-1000 characters) that is added to the incident timeline; an invalid body is now a 400.
api: POST /incidents/:id/resolve takes an optional `note` (1-1000 characters) that is added to the incident timeline; an invalid body is now a 400.
api: DELETE /oncall/:team/rotation removes a team's rotation (204, or 404 when it has none).
api: GET /oncall/:team/next 404 names the team ("no rotation for team: <team>"), like GET /oncall/:team.
api: GET /incidents/:id/postmortem includes action_items, as GET /postmortems/:id does.
api: GET /services/:id/incidents sends X-Total-Count, the number of matching incidents before limit.
api: the maintenance window overlap 409 (create and edit) also carries conflicting_window_id, conflicting_starts_at and conflicting_ends_at; the error text is unchanged.
api: GET /incidents/:id/export sends Content-Disposition: attachment; filename="incident-<id>.json" (or .md per format) on 200s.
api: POST /probes/results rejects a status_code outside 100-599 with 400 (null still allowed); one bad item rejects the whole batch.
ingest: GET /metrics exposes ingest_build_info{version} 1 (gauge, always 1; version is the ingest package version).

api: GET /services/:id/slo sends a weak ETag and answers a matching If-None-Match with 304.
api: GET /webhooks/:id/deliveries/:deliveryId sends Cache-Control: no-store on every response (200, 404).
api: GET /oncall/:team/next sends Cache-Control: no-store (200 and 404).
api: GET /services/:id/incidents accepts ?limit= (1-100) to return only the newest N incidents; without it the list is unlimited.
api: GET /incidents/:id/export includes the incident's sorted tags (JSON `tags` field, Markdown `Tags` line).
api: GET /public/uptime omits archived services, like GET /services.
api: GET /incidents/:id/export includes public_updates (oldest first, [] when none) in JSON and a Public updates section in Markdown.
api: GET /action-items/:id returns one action item; 404 names the id when it does not exist.
api: GET /postmortems/:id sends a weak ETag and answers a matching If-None-Match with 304.
api: GET /teams/:team/channels sends X-Total-Count, the number of matching channels before limit and offset (200 and 304).
api: POST /services sends Location: /services/<id> with the 201.
api: PATCH /incidents/:id/owner adds a note to the incident timeline when the owner is set, changed or cleared (none when unchanged).
api: GET /services/:id/rotation and /on-call 404 now name the service id ("no rotation for service <id>").
api: POST /incidents answers an unknown service_id with the standard 400 (`invalid request` plus an issue on `service_id`) instead of a bare `unknown service_id` error.
api: DELETE /services/:id 409 now reports incident_count and archive_url, and its error message suggests archiving instead.
api: GET /maintenance/:id sends a weak ETag and answers a matching If-None-Match with 304.
api: GET /incidents/:id/escalations sends an X-Total-Count header with the number of escalations (absent on 404).
api: GET /public/status takes an optional ?service_id= filter (400 on a non-positive-integer or repeated value; an unknown service returns an empty services list).
api: GET /public/status omits archived services (archived_at set); ?service_id= of an archived service returns an empty services list.
api: GET /metrics answers 404 naming the id when service_id matches no service, instead of 200 with an empty list.
api: PATCH /teams/:team/channels/:id trims the name and allows 1-64 characters, like create (was 80, spaces kept); a blank or longer name is a 400.
api: GET /public/incidents sends Cache-Control: no-store on every response.
api: GET /webhooks/:id sends Cache-Control: no-store on every response (200, 404).
api: GET /services/:id/incidents accepts a repeatable ?severity= filter (OR-ed, AND-ed with status; 400 on unknown values).
api: /healthz/ping is exempt from the rate limit, like /health and /healthz.
api: GET /services answers an unknown or empty ?sort= with the standard 'invalid request' 400 body (issues names sort).
api: GET /slo takes an optional team filter (exact owner team match); X-Total-Count counts only the filtered services.
api: GET /healthz sends Cache-Control: no-store on every response (200, 503).
api: GET /maintenance/overlaps takes an optional service_id filter (400 if malformed, [] if unknown).
api: GET /webhooks accepts ?event_type= to list the subscriptions that receive that event; unknown values get a 400.
api: GET /probes takes an optional ?service_id= filter (400 on a non-positive-integer or repeated value; an unknown service returns []).
api: GET /probes sends Cache-Control: no-store (200 and 400).
api: GET /services sends a weak ETag and answers a matching If-None-Match with 304.
api: GET /incidents/:id sends a weak ETag and answers a matching If-None-Match with 304.
api: GET /action-items accepts ?due_before=YYYY-MM-DD to list items due strictly before a date (400 on an invalid or repeated value).
api: GET /tags lists every tag in use with its incident count, sorted by tag.
api: GET /reports/incidents.csv accepts a repeatable ?severity= filter (SEV1..SEV4; unknown value is a 400); `tidepool export incidents` gains --severity.
api: PATCH /incidents/:id refuses a title longer than 200 characters with a 400.
api: POST /incidents rejects titles longer than 200 characters with 400 invalid request.
api: POST /services and PATCH /services/:id return 400 when name is over 100 characters or owner_team over 64 (counted after trim).
api: POST /incidents/:id/timeline rejects an author longer than 100 characters (after trimming) with 400 invalid request.
api: POST /incidents and PATCH /incidents/:id refuse a responder (or deprecated assignee) over 100 characters after trimming (400 invalid request).
api: POST /webhooks and PATCH /webhooks/:id refuse secrets over 256 characters (400 naming secret).
api: POST /oncall/:team/rotation accepts at most 50 people (400 above that), as service rotations do.
api: GET /action-items accepts ?incident_id= to list only the items of one incident.
api: GET /action-items accepts ?team= to list only items whose incident's service has that owner team.
api: PATCH /postmortems/:id caps impact and root_cause at 10000 characters, like summary (400 otherwise).
api: POST /incidents/:id/acknowledge, /resolve and /reopen answer 400 when X-Tidepool-User is longer than 100 characters (trimmed).
api: GET /action-items/summary accepts ?service_id= to count one service's items; repeated query keys are now a 400.
api: GET /services sends Referrer-Policy: no-referrer on every response (200, 400).
api: GET /services/:id/slo sends X-Frame-Options: DENY on every response (200, 404).
api: GET /services/:id/slo sends X-Content-Type-Options: nosniff on every response (200, 404).
api: GET /postmortems logs the request duration as ms=<n> on the postmortems.listed and postmortems.not_modified lines.
api: GET /postmortems sends X-Frame-Options: DENY on every response (200, 304, 400).
docs: AGENTS.md tells agents that Read takes file paths only and to use ls/find/grep for directories (fixes EISDIR Read failures).
api: GET /incidents sends Referrer-Policy: no-referrer on every response (200, 304, 400).
api: GET /action-items sends Referrer-Policy: no-referrer on every response (200, 304, 400).
api: GET /maintenance sends Cross-Origin-Resource-Policy: same-origin on every response (200, 304, 400).
api: test that GET /incidents logs count=<n> on empty, non-empty and paged lists.
api: test that GET /postmortems logs postmortems.listed count=<n> (empty and non-empty list).
api: test that GET /postmortems/:id/action-items logs postmortem_action_items.listed count=<n> (empty, non-empty and limited list).
api: test that GET /action-items logs action_items.listed count=<n> (empty and non-empty list).
api: test that GET /maintenance logs maintenance.list count=<n> (empty, non-empty and limited list).
api: test that GET /services/:id/maintenance logs maintenance.service_list count=<n> (empty, non-empty and limited list).
api: test that GET /slo logs count=<n> for the returned items.
api: test that GET /services/:id/alerts logs alerts.list count=<n> (empty, non-empty and limited list).
`GET /postmortems` now returns 400 `invalid request` naming any unknown query parameter. Clients sending extra keys, such as cache-busters, now get 400 instead of having them silently stripped.
`GET /webhooks/:id/deliveries` now returns 400 naming any query parameter given more than once (previously only some repeated params failed, by accident).
api: GET /webhooks/:id/deliveries sends Content-Language: en on 200 and 304.
api: GET /incidents/:id/public-updates sends Vary: Accept-Encoding (also on 304, 400 and 404).
api: GET /incidents/:id/public-updates logs incident.public_updates_list incident_id=<id> count=<n> on 200 (tests: empty, non-empty, limited list; no line on 404/400/304).
api: GET /incidents/:id/public-updates echoes X-Request-Id header (1..128 printable ASCII) on 200, 304, 400 and 404.
api: HEAD /postmortems/:id/action-items answers with the same status and headers as GET and no body.
api: POST /incidents sends Location: /incidents/<id> with the 201.
api: PATCH /incidents/:id appends a timeline note "Severity changed from X to Y" when severity changes, authored by X-Tidepool-User (400 if over 100 characters).
api: PATCH /teams/:team/channels/:id answers 409 "channel name already in use" when the new name is taken by another channel in the team (same case-insensitive, trimmed rule as create).
api: PATCH /postmortems/:id logs postmortem.edited postmortem_id=<id> fields=<field,names|-> on 200 when fields change.
docs: list every web route in the README (action items, postmortems, SLO, status page, enhanced service page and incident detail descriptions).
cli: `action-items [--overdue] [--owner <email>] [--json]` lists open action items across all postmortems, ordered by due date; `--owner` is an exact, case-insensitive email match.
probe: add `-dry-run` flag to run checks and log results (`probe.result reported=false`) without reporting them to the API.
ingest: a `tidepool_service_id` label that is set but not a positive whole number now logs an `alert.service_id_invalid` warning (`source`, `fingerprint`, `value`); the service fallback is unchanged.
api: GET /tags sends X-Total-Count on a 200, the number of tags returned (after any q filter).
ingest: add INGEST_DEFAULT_SEVERITY (SEV1-SEV4, case-insensitive; default SEV3) as the severity for alerts whose severity label is missing or unmapped; an invalid value exits 2 at startup.
web: component tests for StatusBanner (each status, empty list, worst status wins)

## Service archiving

Services can be archived and unarchived. `POST /services/:id/archive` and `/unarchive` are idempotent, `GET /services` hides archived services unless `?archived=true`, and `POST /incidents` on an archived service answers 409. The web services page has a "Show archived" filter and an Archive/Unarchive button, and the CLI has `tidepool services list --archived|archive|unarchive`. Webhooks and escalation for already-open incidents are not paused; see RUNBOOK.md.

PRs: #204, #206, #207, #208

## Time zones

The web app has a time-zone setting (#188), and the CLI takes `--tz <IANA zone>` or `TIDEPOOL_TZ` to show every timestamp it prints in that zone, with its abbreviation. The default stays UTC and the API stays UTC; `--json`/`export` output is unchanged. An invalid CLI zone exits 2.

PRs: #188, #191

## Incident tags

Incidents carry tags. `PUT /incidents/:id/tags` replaces an incident's tag set, and `GET /incidents?tag=` filters by tag (repeatable, AND). In the CLI, `tidepool incidents tag <id> <tag...|--clear>` sets an incident's tags and `incidents list --tag` (repeatable, AND) filters by them. The web incident list and detail show tags as chips, and the list has a tag filter.

PRs: #177, #185, #190

## Incident responder

The incident `assignee` is now `responder` everywhere: DB column (renamed in place on startup), API responses, webhook payloads, the CSV column (same position) and the web app and CLI. **Breaking:** responses, webhook payloads (no alias) and the CSV header no longer carry `assignee`. For one release, request bodies still accept `assignee` as a deprecated alias; if both are given they must match (400). Queued webhook events are rewritten on startup.

## Unique service names

Service names are unique ignoring case and surrounding spaces, enforced by a SQLite unique index. `POST /services` and `PATCH /services/:id` answer 409 `service name already in use` on a clash. On startup, existing duplicates are renamed `<name> (<n>)` (lowest id keeps its name; nothing is deleted) and recorded in `service_name_migrations`. See RUNBOOK.md for rollback.

## CLI import

`tidepool import <file|->` creates an incident from an `export` JSON file and replays its notes.

## Polyglot services

Python `ingest/` service for Alertmanager and Grafana webhooks, a Go `probe/` binary that reports to `POST /probes/results` and `GET /probes`, Dockerfiles, a Terraform ECS module and CI jobs for each language. Probe failures mark a service degraded on `/public/status`.

PRs: [#127](https://github.com/usespotlightai/qa-tidepool/pull/127), [#118](https://github.com/usespotlightai/qa-tidepool/pull/118), [#121](https://github.com/usespotlightai/qa-tidepool/pull/121), [#119](https://github.com/usespotlightai/qa-tidepool/pull/119), [#129](https://github.com/usespotlightai/qa-tidepool/pull/129), [#125](https://github.com/usespotlightai/qa-tidepool/pull/125), [#130](https://github.com/usespotlightai/qa-tidepool/pull/130)

## Reports

`/reports/response-times`, `/reports/volume`, `incidents.csv` and `/reports/weekly` endpoints, a web `/reports` page, and the CLI `export incidents` and `report` commands.

PRs: [#114](https://github.com/usespotlightai/qa-tidepool/pull/114), [#112](https://github.com/usespotlightai/qa-tidepool/pull/112), [#113](https://github.com/usespotlightai/qa-tidepool/pull/113), [#126](https://github.com/usespotlightai/qa-tidepool/pull/126), [#117](https://github.com/usespotlightai/qa-tidepool/pull/117), [#116](https://github.com/usespotlightai/qa-tidepool/pull/116), [#128](https://github.com/usespotlightai/qa-tidepool/pull/128)

## Webhooks

Webhook subscriptions with HMAC-signed delivery, retries, a delivery log, redeliver and ping. Events are emitted for incidents, escalations, budget alerts and maintenance. Managed from the CLI and the web notifications page.

PRs: [#98](https://github.com/usespotlightai/qa-tidepool/pull/98), [#100](https://github.com/usespotlightai/qa-tidepool/pull/100), [#107](https://github.com/usespotlightai/qa-tidepool/pull/107), [#105](https://github.com/usespotlightai/qa-tidepool/pull/105), [#103](https://github.com/usespotlightai/qa-tidepool/pull/103), [#104](https://github.com/usespotlightai/qa-tidepool/pull/104), [#106](https://github.com/usespotlightai/qa-tidepool/pull/106), [#108](https://github.com/usespotlightai/qa-tidepool/pull/108), [#115](https://github.com/usespotlightai/qa-tidepool/pull/115), [#109](https://github.com/usespotlightai/qa-tidepool/pull/109), [#102](https://github.com/usespotlightai/qa-tidepool/pull/102), [#110](https://github.com/usespotlightai/qa-tidepool/pull/110), [#101](https://github.com/usespotlightai/qa-tidepool/pull/101), [#111](https://github.com/usespotlightai/qa-tidepool/pull/111)

## Maintenance windows and status page

Maintenance windows (with a SEV3 severity cap), public status, uptime and incident updates, the public web `/status` page, and the CLI `maintenance` and `status` commands.

PRs: [#84](https://github.com/usespotlightai/qa-tidepool/pull/84), [#86](https://github.com/usespotlightai/qa-tidepool/pull/86), [#87](https://github.com/usespotlightai/qa-tidepool/pull/87), [#88](https://github.com/usespotlightai/qa-tidepool/pull/88), [#92](https://github.com/usespotlightai/qa-tidepool/pull/92), [#93](https://github.com/usespotlightai/qa-tidepool/pull/93), [#94](https://github.com/usespotlightai/qa-tidepool/pull/94), [#95](https://github.com/usespotlightai/qa-tidepool/pull/95), [#97](https://github.com/usespotlightai/qa-tidepool/pull/97), [#90](https://github.com/usespotlightai/qa-tidepool/pull/90), [#96](https://github.com/usespotlightai/qa-tidepool/pull/96)

## Reliability / SLOs

Per-service `slo_target`, availability and burn-rate maths, SLO report endpoints, budget alerts, a web SLO page and the CLI `slo` command. Also adds postmortems and action items.

PRs: [#69](https://github.com/usespotlightai/qa-tidepool/pull/69), [#73](https://github.com/usespotlightai/qa-tidepool/pull/73), [#77](https://github.com/usespotlightai/qa-tidepool/pull/77), [#79](https://github.com/usespotlightai/qa-tidepool/pull/79), [#80](https://github.com/usespotlightai/qa-tidepool/pull/80), [#70](https://github.com/usespotlightai/qa-tidepool/pull/70), [#71](https://github.com/usespotlightai/qa-tidepool/pull/71), [#72](https://github.com/usespotlightai/qa-tidepool/pull/72)

## CLI

The `tidepool` CLI: client, `oncall`, and `incidents` list/show/ack/resolve/note, with an e2e suite against the real API.

PRs: [#61](https://github.com/usespotlightai/qa-tidepool/pull/61), [#62](https://github.com/usespotlightai/qa-tidepool/pull/62), [#64](https://github.com/usespotlightai/qa-tidepool/pull/64), [#65](https://github.com/usespotlightai/qa-tidepool/pull/65), [#66](https://github.com/usespotlightai/qa-tidepool/pull/66), [#67](https://github.com/usespotlightai/qa-tidepool/pull/67), [#68](https://github.com/usespotlightai/qa-tidepool/pull/68), [#76](https://github.com/usespotlightai/qa-tidepool/pull/76)

## Escalation

Escalation data model, escalation rule and runner, an in-process worker, `GET /incidents/:id/escalations` and display on the incident page.

PRs: [#53](https://github.com/usespotlightai/qa-tidepool/pull/53), [#56](https://github.com/usespotlightai/qa-tidepool/pull/56), [#57](https://github.com/usespotlightai/qa-tidepool/pull/57), [#54](https://github.com/usespotlightai/qa-tidepool/pull/54), [#58](https://github.com/usespotlightai/qa-tidepool/pull/58)

## On-call

Rotations and `GET /oncall`, per-service rotations and on-call lookup, auto-assignment of new incidents, and an on-call section on the service page.

PRs: [#7](https://github.com/usespotlightai/qa-tidepool/pull/7), [#47](https://github.com/usespotlightai/qa-tidepool/pull/47), [#49](https://github.com/usespotlightai/qa-tidepool/pull/49), [#12](https://github.com/usespotlightai/qa-tidepool/pull/12), [#51](https://github.com/usespotlightai/qa-tidepool/pull/51), [#50](https://github.com/usespotlightai/qa-tidepool/pull/50)

## Incident owners

Owner columns, `PATCH /incidents/:id/owner`, an owner filter on `GET /incidents`, and owner display and filtering in the web list.

PRs: [#33](https://github.com/usespotlightai/qa-tidepool/pull/33), [#34](https://github.com/usespotlightai/qa-tidepool/pull/34), [#36](https://github.com/usespotlightai/qa-tidepool/pull/36), [#38](https://github.com/usespotlightai/qa-tidepool/pull/38), [#48](https://github.com/usespotlightai/qa-tidepool/pull/48)

## Incidents (foundation)

Services and incidents CRUD, timeline, acknowledge/resolve, MTTA/MTTR `GET /metrics`, the web app, CI, rate limiting and `/healthz`.

PRs: [#2](https://github.com/usespotlightai/qa-tidepool/pull/2), [#4](https://github.com/usespotlightai/qa-tidepool/pull/4), [#8](https://github.com/usespotlightai/qa-tidepool/pull/8), [#9](https://github.com/usespotlightai/qa-tidepool/pull/9), [#10](https://github.com/usespotlightai/qa-tidepool/pull/10), [#15](https://github.com/usespotlightai/qa-tidepool/pull/15), [#17](https://github.com/usespotlightai/qa-tidepool/pull/17), [#19](https://github.com/usespotlightai/qa-tidepool/pull/19), [#20](https://github.com/usespotlightai/qa-tidepool/pull/20), [#5](https://github.com/usespotlightai/qa-tidepool/pull/5), [#41](https://github.com/usespotlightai/qa-tidepool/pull/41), [#26](https://github.com/usespotlightai/qa-tidepool/pull/26)
