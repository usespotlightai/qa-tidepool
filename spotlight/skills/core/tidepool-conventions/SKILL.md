---
name: tidepool-conventions
description: Tidepool's code rules from SPEC.md and how to build, typecheck and test it
---
Tidepool is an npm workspaces monorepo on Node 22: `api/` (Hono, better-sqlite3,
zod, vitest) and `web/` (React, Vite, vitest). `SPEC.md` at the repository root
says what to build; read it before you plan or judge a change.

Rules from `SPEC.md`:

- TypeScript strict mode everywhere. No `any`, no `@ts-ignore`.
- Every endpoint has tests. Put a new API test in `api/test/`, next to the ones
  for its neighbours, and a web test next to its component.
- Keep pull requests small and focused.
- Pull request titles have the form `area: summary`, in lower case, where
  area is one of api, web, cli, ingest, probe, deploy, ci or docs. For
  example: `api: name the resource in every 404`.

Commands, from the repository root:

- `npm ci --ignore-scripts` installs.
- `npm run typecheck` runs `tsc --noEmit` in both workspaces.
- `npm test` runs vitest in both workspaces. Use `npm test -w api` or
  `npm test -w web` for one.
- There is no linter. Do not claim that a linter passed.

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run typecheck` and
`npm test`. A change that fails any of them is not done.

Status changes and timestamps go through the injected clock, not `Date.now()`.
`GET /healthz` reports the database status.
