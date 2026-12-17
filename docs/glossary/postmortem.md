# Postmortem

**Postmortem** is the written review of a resolved SEV1 or SEV2 incident: summary, impact, root cause, timeline and action items.

## In the API
- `POST /incidents/:id/postmortem` creates one in `draft`; `GET /incidents/:id/postmortem` and `GET /postmortems/:id` read it.
- `GET /postmortems?state=draft|in_review|published` lists them.
- `PATCH /postmortems/:id` edits it while it is `draft` or `in_review`.
- `POST /postmortems/:id/submit` moves `draft` to `in_review`; `POST /postmortems/:id/return` moves it back to `draft`.
- `POST /postmortems/:id/publish` moves `in_review` to `published`, which is read-only.

## Related
- [Incident](incident.md)
