#!/bin/bash
# Builds the services at the checked-out commit and starts production. Keeps the secrets in deploy/production/.env.
# With SPOTLIGHT_NETWORK, the deployer and Grafana also join that Docker network.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
touch .env
add() { grep -q "^$1=" .env || printf '%s=%s\n' "$1" "$2" >> .env; }
add TIDEPOOL_SECRET_KEY "$(openssl rand -hex 32)"
add GRAFANA_ADMIN_PASSWORD "$(openssl rand -hex 16)"
add HOOK_SECRET "whsec_$(openssl rand -base64 32)"
add OPERATOR_TOKEN "$(openssl rand -hex 24)"
add SPOTLIGHT_WEBHOOK_SECRET "$(openssl rand -hex 32)"
add DEPLOY_DIR "$(git rev-parse --show-toplevel)"
[ -z "${SPOTLIGHT_NETWORK:-}" ] || add COMPOSE_FILE compose.yml:compose.spotlight.yml
export TIDEPOOL_VERSION="${TIDEPOOL_VERSION:-$(git rev-parse --short=12 HEAD)}"
docker compose up -d --build --wait "$@"
docker compose restart grafana # it reads its rules only when it starts
echo "Tidepool $TIDEPOOL_VERSION is up: http://localhost:18081 (Grafana: http://localhost:13001)"
