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
