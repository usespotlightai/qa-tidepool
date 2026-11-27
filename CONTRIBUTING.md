# Contributing

Tidepool is an npm workspaces repo (`api`, `web`). The rules are in [SPEC.md](SPEC.md).

## Install

From the repo root:

```
npm ci --ignore-scripts
```

## Test and typecheck

From the repo root:

```
npm test
npm run typecheck
```

Both run in every workspace. To run one workspace, add `-w api` or `-w web`.

## Pull requests

- Keep PRs small and focused.
- Title them "Area: summary": a lowercase area (api, web, ci, docs) and an imperative summary, e.g. "api: add GET /healthz". Don't add a "(#n)" suffix; the squash merge adds it.
- Series PRs may use "Feature n/m: summary", as in "Web 2/4: ...".
