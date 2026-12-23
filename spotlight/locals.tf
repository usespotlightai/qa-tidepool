locals {
  repository = "usespotlightai/qa-tidepool"

  # Resolves only on the network of production (deploy/production/compose.spotlight.yml).
  deployer_url = "http://deployer.tidepool.internal:8090"
  grafana_url  = "http://grafana.tidepool.internal:3000"
  tidepool_url = "http://api.tidepool.internal:3000"

  # The label of the pools whose hosts are on that network.
  production_network = "tidepool-prod"

  # The label of the pools whose hosts cannot reach that network.
  outside_production = "outside-prod"

  # Skip native build scripts: better-sqlite3 ships prebuilt binaries.
  setup_command = "npm ci --ignore-scripts || npm install --ignore-scripts"

  # Tidepool's own runner image: the stock runner plus pip/venv, pytest, ruff, uv
  # and Go 1.27.4, which ingest/ (Python) and probe/ (Go) need. The stock image has
  # Node and a bare python3 only. Built from qa-report/tidepool-runner/Dockerfile.
  runner_image = "tidepool-runner:dev"

  # Run the checks for what the branch changed, like CI's path filters (R7-W1).
  check_command = <<-EOT
    set -e
    changed=$(git diff --name-only refs/spotlight/base...HEAD)
    if echo "$changed" | grep -qE '^(api|web|cli)/|^package(-lock)?\.json$'; then npm run typecheck && npm test; fi
    if echo "$changed" | grep -q '^ingest/'; then (cd ingest && ruff check . && ruff format --check . && pytest -q); fi
    if echo "$changed" | grep -q '^probe/'; then (cd probe && go vet ./... && test -z "$(gofmt -l .)" && go test ./... -race); fi
    if echo "$changed" | grep -q '^deploy/terraform/'; then (cd deploy/terraform && terraform fmt -check -recursive && terraform init -backend=false -input=false >/dev/null && terraform validate); fi
  EOT
}
