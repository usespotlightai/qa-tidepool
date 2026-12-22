#!/bin/bash
# Builds the services at the checked-out commit and starts production. Keeps the secrets in deploy/production/.env.
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -f .env ]; then
  (umask 077; printf 'TIDEPOOL_SECRET_KEY=%s\nGRAFANA_ADMIN_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" > .env)
fi
export TIDEPOOL_VERSION="${TIDEPOOL_VERSION:-$(git rev-parse --short=12 HEAD)}"
docker compose up -d --build --wait "$@"
echo "Tidepool $TIDEPOOL_VERSION is up: http://localhost:18081 (Grafana: http://localhost:13001)"
