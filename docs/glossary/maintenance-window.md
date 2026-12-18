# Maintenance window

**Maintenance window** is a period of planned work on one service, with a start and an end, during which tidepool treats the service as under maintenance.

## States
State is derived, not stored, and a window is half-open `[starts_at, ends_at)`: `scheduled` before the start, `active` from the start until the end, `completed` at or after the end, and `canceled` once `canceled_at` is set, which wins over the others.

## Rules
- `ends_at` must be after `starts_at`, and a window may be at most 7 days long (400 otherwise); a `starts_at` more than 60 seconds in the past is also 400.
- Windows on the same service cannot overlap (409); back-to-back windows are allowed.
- Only scheduled windows are fully editable; an active window can change only `title`, `description` and `ends_at`; completed and canceled windows are read-only (409). Canceling a canceled or completed window is 409.

## What an active window changes
- A new SEV1 or SEV2 on the service is stored as SEV3, unless `force_severity` is true; `severity_capped_from` is returned when the cap applied.
- Maintenance time is subtracted from SLO downtime, so budget burn alerts do not count it; a window canceled while active counts only up to `canceled_at`.
- The service's public status is `maintenance`, even over an open SEV1, and webhook subscriptions can receive `maintenance.started`.

## In the API
- `POST /services/:id/maintenance` and `GET /services/:id/maintenance` create and list one service's windows; `GET /maintenance` lists all of them.
- `GET /maintenance/overlaps`, `GET /maintenance/:id`, `PATCH /maintenance/:id` and `POST /maintenance/:id/cancel` act on windows by time range or id.
- `GET /public/status` shows `active_maintenance` and `next_maintenance` for each service.

## Related
- [Incident](incident.md)
- [Severity](severity.md)
