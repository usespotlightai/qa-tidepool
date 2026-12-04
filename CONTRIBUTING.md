# Contributing

Tidepool is an npm workspaces repo (`api`, `web`, `cli`) with a Python service (`ingest/`) and a Go service (`probe/`). The rules are in [SPEC.md](SPEC.md).

## Install

From the repo root:

```
npm ci --ignore-scripts
npm run build -w cli
```

CI builds `cli` before typecheck and tests, so do the same.

## Test and typecheck

From the repo root:

```
npm test
npm run typecheck
```

Both run in every workspace. To run one workspace, add `-w api`, `-w web` or `-w cli`.

### Running specific test files

To run a specific test file from an agent or script, use the workspace flag and pass the test path to vitest:

```
npm test -w api -- test/webhook-deliveries-repeated.test.ts
npm test -w cli -- test/cli-command.test.ts
```

**Important:** Always use `-w <workspace> -- <test-path>` syntax when running individual test files. Do not use paths like `api/test/...` without the workspace flag, as the cwd context matters for file resolution.

## ingest (Python 3.11)

```
pip install -e "ingest[dev]"
cd ingest
ruff check .
ruff format --check .
pytest
```

## probe (Go 1.27, stdlib only)

From `probe/`:

```
go vet ./...
gofmt -l .        # must print nothing
go test ./... -race
```

## Pull requests

- Keep PRs small and focused.
- Title them "Area: summary": a lowercase area (api, web, ci, docs) and an imperative summary, e.g. "api: add GET /healthz". Don't add a "(#n)" suffix; the squash merge adds it.
- Series PRs may use "Feature n/m: summary", as in "Web 2/4: ...".
