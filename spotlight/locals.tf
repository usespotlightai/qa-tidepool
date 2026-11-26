locals {
  repository    = "usespotlightai/qa-tidepool"
  setup_command = "npm ci --ignore-scripts || npm install --ignore-scripts"
  # Root script runs the tests of every workspace (api, web) that has them.
  check_command = "npm test"
}
