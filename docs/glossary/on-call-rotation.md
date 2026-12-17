# On-call rotation

**On-call rotation** is the ordered list of people who take turns being the person to contact, with the date it starts.

Each person is on call for one week at a time, in UTC. A rotation belongs to a team or to a single service.

## Team and service rotations
- A team rotation has `people` (names) and `rotation_start` (YYYY-MM-DD). Weeks are counted from that date.
- A service rotation has `people` (name, email, optional phone), `start_date` and `handover_weekday` (a weekday name such as `monday`). The first shift starts on the latest handover weekday on or before `start_date`.
- When an incident opens without a responder, the service's own rotation wins, then the rotation of its `owner_team`. Escalation uses the service rotation.

## In the API
- Team: `POST /oncall/:team/rotation` sets it and replaces any earlier one; `DELETE /oncall/:team/rotation` removes it.
- Team: `GET /oncall` lists who is on call for every team; `GET /oncall/:team`, `GET /oncall/:team/next` and `GET /oncall/:team/schedule` read one team.
- Service: `PUT /services/:id/rotation` sets it and replaces any earlier one; `GET /services/:id/rotation` and `DELETE /services/:id/rotation` read and remove it.
- Service: `GET /services/:id/on-call` returns who is on call now.
- A team or service with no rotation, or one that has not started yet, returns 404.

## Related
- [Escalation policy](escalation-policy.md)
- [Incident](incident.md)
