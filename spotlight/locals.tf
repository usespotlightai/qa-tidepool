locals {
  repository = "usespotlightai/qa-tidepool"

  # Skip native build scripts: better-sqlite3 ships prebuilt binaries.
  setup_command = "npm ci --ignore-scripts || npm install --ignore-scripts"

  # Tidepool's own runner image: the stock runner plus pip/venv, pytest, ruff, uv
  # and Go 1.27.4, which ingest/ (Python) and probe/ (Go) need. The stock image has
  # Node and a bare python3 only. Built from qa-report/tidepool-runner/Dockerfile.
  runner_image = "tidepool-runner:dev"

  # There is no linter; typecheck and the tests of both workspaces are what CI runs.
  check_command = "npm run typecheck && npm test"
}
