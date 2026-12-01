#!/usr/bin/env bash
# Smoke test for the compose stack. Needs only curl and jq (plus docker unless SMOKE_NO_UP=1).
# Env: API_URL, INGEST_URL, WEB_URL, SMOKE_TIMEOUT (seconds, default 60),
#      SMOKE_NO_UP=1 to use an already running stack (no bring-up, no teardown).
set -euo pipefail

API_URL="${API_URL:-http://localhost:3000}"
INGEST_URL="${INGEST_URL:-http://localhost:8080}"
WEB_URL="${WEB_URL:-http://localhost:8081}"
SMOKE_TIMEOUT="${SMOKE_TIMEOUT:-60}"
SMOKE_NO_UP="${SMOKE_NO_UP:-0}"

cd "$(dirname "$0")/.."

STEP="startup"
STARTED=0

step() { STEP="$1"; echo "==> $1"; }
fail() { echo "FAILED at step: $STEP: $*" >&2; exit 1; }

cleanup() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    echo "FAILED at step: $STEP (exit $code)" >&2
    if [ "$STARTED" = 1 ]; then docker compose logs --tail=50 >&2 || true; fi
  fi
  if [ "$STARTED" = 1 ]; then docker compose down -v >&2 || true; fi
  exit "$code"
}
trap cleanup EXIT

assert_eq() { [ "$2" = "$3" ] || fail "$1: expected '$3', got '$2'"; }

# retry <description> <command...>: run until it succeeds or SMOKE_TIMEOUT passes.
retry() {
  local what="$1" end=$((SECONDS + SMOKE_TIMEOUT))
  shift
  until "$@"; do
    [ "$SECONDS" -lt "$end" ] || fail "timed out waiting for $what"
    sleep 2
  done
}

post_json() { curl -sS -f -X POST -H 'Content-Type: application/json' -d "$2" "$1"; }

alert_payload() {
  jq -n --arg status "$1" --arg fp "$FINGERPRINT" --arg name "$ALERTNAME" '{
    version: "4", status: $status, receiver: "tidepool",
    alerts: [{status: $status, fingerprint: $fp,
      labels: {alertname: $name, severity: "critical", tidepool_service_id: "1"},
      annotations: {summary: $name}}]}'
}

incidents_for_alert() {
  curl -sS -f "$API_URL/incidents?service_id=1" | jq --arg t "$ALERTNAME" '[.[] | select(.title == $t)]'
}

if [ "$SMOKE_NO_UP" != 1 ] && ! curl -sS -f -o /dev/null "$API_URL/healthz" 2>/dev/null; then
  step "bring up the stack"
  STARTED=1
  docker compose up -d --build --wait
fi

RUN_ID="$(date +%s)"
FINGERPRINT="smoke-$RUN_ID"
ALERTNAME="smoke alert $RUN_ID"

step "create service"
svc="$(post_json "$API_URL/services" "$(jq -n --arg n "smoke-$RUN_ID" '{name: $n, owner_team: "smoke"}')")"
assert_eq "service id (deploy/compose/probe.json expects 1; run 'docker compose down -v' if the volume is stale)" \
  "$(jq -r .id <<<"$svc")" 1

step "ingest firing alert twice"
# The first delivery opens the incident; the duplicate is ignored.
for expected in 1 0; do
  res="$(post_json "$INGEST_URL/webhooks/alertmanager" "$(alert_payload firing)")"
  assert_eq "ingest processed" "$(jq -r .processed <<<"$res")" "$expected"
done

step "exactly one incident after duplicate firing"
list="$(incidents_for_alert)"
assert_eq "incident count" "$(jq length <<<"$list")" 1
assert_eq "incident status" "$(jq -r '.[0].status' <<<"$list")" triggered

step "ingest resolved alert"
post_json "$INGEST_URL/webhooks/alertmanager" "$(alert_payload resolved)" >/dev/null
list="$(incidents_for_alert)"
assert_eq "incident count" "$(jq length <<<"$list")" 1
assert_eq "incident status" "$(jq -r '.[0].status' <<<"$list")" resolved

step "probe reports results"
# The probe's first cycles 404 until the service exists and are dropped, so poll.
probes_ready() {
  curl -sS -f "$API_URL/probes" | jq -e '[.[] | select(.service_id == 1)] | length >= 3' >/dev/null
}
retry "probe results for service 1" probes_ready
probes="$(curl -sS -f "$API_URL/probes")"
assert_eq "api-healthz ok" "$(jq -r '.[] | select(.probe == "api-healthz") | .ok' <<<"$probes")" true
assert_eq "web-expect-418 ok" "$(jq -r '.[] | select(.probe == "web-expect-418") | .ok' <<<"$probes")" false

step "public status lists the service"
# /public/status is not probe-derived, so only check it responds and includes service 1.
status="$(curl -sS -f "$API_URL/public/status")"
assert_eq "service 1 in public status" "$(jq '[.services[] | select(.id == 1)] | length' <<<"$status")" 1

step "web proxies /api/health"
assert_eq "web /api/health status" "$(curl -sS -f "$WEB_URL/api/health" | jq -r .status)" ok

step "done"
echo "smoke test passed"
