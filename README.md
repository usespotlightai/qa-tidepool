# Tidepool

A small incident and on-call tracker for engineering teams.

- **api/**: TypeScript HTTP API (Hono on Node 22), SQLite storage, Vitest tests
- **web/**: React + Vite single-page app that talks to the API
- **CLI**: `tidepool` command for paging and acknowledging incidents (later)

See [SPEC.md](SPEC.md) for what to build. Work is planned and built by coding agents through Spotlight.

## Running

Start the API (port 3000), then the web app, which proxies `/api/*` to it:

```
npm run dev -w api
npm run dev -w web
```

## Rate limiting

The API limits each client IP to `RATE_LIMIT_MAX` requests (default 100) per
`RATE_LIMIT_WINDOW_MS` (default 60000) and answers 429 with `Retry-After` beyond
that. `/health` and `/healthz` are exempt. Counters are in memory, so this
assumes a single instance. The client IP is the last `X-Forwarded-For` entry,
which assumes exactly one trusted proxy in front of the API.
