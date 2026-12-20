# The Claude Code harness key as a workspace secret, so push pool runs get the stand-in and their egress injects the token.
# Every host of the workspace keeps its own key in its sandbox environment, which goes first, so hosts run as before.
resource "spotlight_secret" "claude_code_oauth_token" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  name         = "CLAUDE_CODE_OAUTH_TOKEN"
  bindings = [
    { host = "api.anthropic.com", name = "authorization", prefix = "Bearer " },
  ]
  value_wo         = var.secret_claude_code_oauth_token
  value_wo_version = 1
}
