variable "runner_pool_dev-host_token" {
  description = "The token the runner pool dev-host claims with; left null, Spotlight issues one when it creates the pool"
  type        = string
  sensitive   = true
  default     = null
}

variable "runner_pool_pando-host_token" {
  description = "The token the runner pool pando-host claims with; left null, the pool keeps the token it has"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "runner_pool_r2-a_token" {
  description = "The token the runner pool r2-a claims with; left null, the pool keeps the token it has"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "runner_pool_r2-b_token" {
  description = "The token the runner pool r2-b claims with; left null, the pool keeps the token it has"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "spotlight_review_hook_url" {
  description = "HTTPS endpoint that is asked before a pull request that changes spotlight/** opens; leave empty to create no hook"
  type        = string
  default     = ""
}

variable "runner_pool_push_provision_secret" {
  description = "The signing secret of the push pool's provision calls; left null, the pool keeps the secret it has"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "egress_push_token" {
  description = "The token the push egress calls Spotlight with; left null, the egress keeps the token it has"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "secret_claude_code_oauth_token" {
  description = "The value of the workspace secret CLAUDE_CODE_OAUTH_TOKEN; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "slack_signing_secret" {
  description = "The signing secret of the Slack app Spotlight QA; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "slack_bot_token" {
  description = "The bot token of the Slack app Spotlight QA; left null, the secret keeps its value"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "deployer_hook_secret" {
  description = "HOOK_SECRET of deploy/production/.env, which signs the calls to the deployer"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "grafana_webhook_secret" {
  description = "SPOTLIGHT_WEBHOOK_SECRET of deploy/production/.env, which signs Grafana's alerts"
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}
