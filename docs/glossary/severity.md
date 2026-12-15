# Severity

**Severity** is the level of an incident, from SEV1 (most serious) to SEV4 (least serious).

## What each level does
- SEV1 sets a service's public status to `outage`; it counts as downtime for the SLO and the budget alerts, and allows a postmortem.
- SEV2 sets the status to `degraded`; it also counts as SLO downtime and allows a postmortem.
- SEV3 sets the status to `degraded`; it does not count as downtime.
- SEV4 never changes the status, and is the only level that can be resolved without being acknowledged first.
- A new SEV1 or SEV2 on a service in planned maintenance is stored as SEV3, unless `force_severity` is true.

## In the API
- `POST /incidents` takes `severity` and `force_severity`, and returns `severity_capped_from` when the cap applied.
- `PATCH /incidents/:id` changes `severity`; it is never capped.
- `GET /incidents?severity=SEV1&severity=SEV2` filters by one or more levels.
- `GET /services/:id/stats` counts open incidents per level in `by_severity`.
- `GET /public/status` shows the status derived from open severities.

## Related
- [Incident](incident.md)
