locals {
  repository = "usespotlightai/qa-tidepool"

  # Skip native build scripts: better-sqlite3 ships prebuilt binaries.
  setup_command = "npm ci --ignore-scripts || npm install --ignore-scripts"

  # There is no linter; typecheck and the tests of both workspaces are what CI runs.
  check_command = "npm run typecheck && npm test"
}
