# Escalation policy

**Escalation policy** is the ordered list of people and channels that are told about an incident, and how long each has before the next one is told.

## In the API
- `escalation_timeout_minutes` on the service sets how long to wait before escalating; set it with `PATCH /services/:id`.
- `GET /incidents/:id/escalations` lists the escalations made for an incident.

## Related
- [Incident](incident.md)
