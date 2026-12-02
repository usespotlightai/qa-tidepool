# Incident

**Incident** is a record of something going wrong with a service, from the first report until it is resolved.

## In the API
- `POST /incidents` opens one; `PATCH /incidents/:id` changes its status.
- `GET /incidents?status=open` lists the open ones.

## Related
- [Escalation policy](escalation-policy.md)
