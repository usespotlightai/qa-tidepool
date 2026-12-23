# The Slack app "Spotlight QA" of the Tidepool Labs Slack workspace: mentions start a chat with core's agent, and
# questions, finished tasks, inbox requests and notices are posted back. Its secrets come from 0600 files at apply time.
module "slack" {
  source  = "usespotlightai/slack/spotlight"
  version = "0.1.0-rc.15"

  workspace     = spotlight_workspace.tidepool-labs.slug
  team          = spotlight_team.core.key
  spotlight_url = "https://spotlight-qa.usespotlight.ai" # the tunnel Slack can reach

  # The module refuses a plan without both values, so the secrets are defined below.
  create_secrets      = false
  signing_secret_name = spotlight_secret.slack_signing_secret.name
  bot_token_name      = spotlight_secret.slack_bot_token.name

  notify          = ["questions", "finished", "inbox_requests", "notices"]
  notices_channel = local.slack_channels.engineering

  routes = {
    delivery = local.slack_channels.engineering
    incident = local.slack_channels.engineering
    review   = local.slack_channels.engineering
  }
}

resource "spotlight_secret" "slack_signing_secret" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "SLACK_SIGNING_SECRET"
  value_wo         = var.slack_signing_secret
  value_wo_version = 1
}

resource "spotlight_secret" "slack_bot_token" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  name         = "SLACK_BOT_TOKEN"
  bindings = [
    { host = "slack.com", name = "authorization", prefix = "Bearer " },
    { host = "files.slack.com", name = "authorization", prefix = "Bearer " },
  ]
  value_wo         = var.slack_bot_token
  value_wo_version = 1
}

locals {
  slack_channels = {
    engineering = "C0CUH4A6QK1"
  }
}

output "slack_webhook_url" {
  description = "The request URL of the Slack app's events and interactivity"
  value       = module.slack.webhook_url
}
