# Linear and Sentry of Tidepool Labs. Their secrets come from 0600 files at apply time. The modules refuse a plan
# without the values, so the secrets are defined here.
module "linear" {
  source = "git::https://github.com/usespotlightai/terraform-spotlight-linear.git?ref=fix/own-comments" # until its release

  workspace     = spotlight_workspace.tidepool-labs.slug
  team          = spotlight_team.core.key
  spotlight_url = "https://spotlight-qa.usespotlight.ai" # the tunnel Linear can reach

  client_id             = var.linear_client_id
  create_client_secret  = false
  client_secret_name    = spotlight_secret.linear_client_secret.name
  create_signing_secret = false
  signing_secret_name   = spotlight_secret.linear_signing_secret.name
}

resource "spotlight_secret" "linear_client_secret" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "LINEAR_CLIENT_SECRET"
  bindings         = [{ host = "api.linear.app" }]
  value_wo         = var.linear_client_secret
  value_wo_version = 1
}

resource "spotlight_secret" "linear_signing_secret" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "LINEAR_SIGNING_SECRET"
  value_wo         = var.linear_signing_secret
  value_wo_version = 1
}

module "sentry" {
  source = "git::https://github.com/usespotlightai/terraform-spotlight-sentry.git?ref=feat/resolve-tool" # until its release

  workspace     = spotlight_workspace.tidepool-labs.slug
  team          = spotlight_team.core.key
  organization  = "tidepool-labs-4q"
  sentry_url    = "https://de.sentry.io" # the organization is in the EU region
  spotlight_url = "https://spotlight-qa.usespotlight.ai"

  line_role    = "incident"
  resolve_tool = true

  create_secrets     = false
  client_secret_name = spotlight_secret.sentry_client_secret.name
  auth_token_name    = spotlight_secret.sentry_auth_token.name
}

resource "spotlight_secret" "sentry_client_secret" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "SENTRY_CLIENT_SECRET"
  value_wo         = var.sentry_client_secret
  value_wo_version = 1
}

resource "spotlight_secret" "sentry_auth_token" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "SENTRY_AUTH_TOKEN"
  bindings         = [{ host = "de.sentry.io", location = "header", name = "authorization", prefix = "Bearer " }]
  value_wo         = var.sentry_auth_token
  value_wo_version = 1
}

variable "linear_client_id" {
  description = "The client ID of the Linear app Spotlight QA"
  type        = string
  default     = "205ce2fdd7ecfa4e524ae821f897c66f"
}

variable "linear_client_secret" {
  description = "The client secret of the Linear app Spotlight QA; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "linear_signing_secret" {
  description = "The signing secret of the Linear webhook; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "sentry_client_secret" {
  description = "The client secret of the Sentry integration Spotlight QA; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "sentry_auth_token" {
  description = "The auth token of the Sentry integration Spotlight QA; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}
