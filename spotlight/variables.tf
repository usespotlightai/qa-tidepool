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
