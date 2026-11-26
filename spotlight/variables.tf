variable "runner_pool_my-mac-pool_token" {
  description = "The token the runner pool my-mac-pool claims with; left null, Spotlight issues one when it creates the pool"
  type        = string
  sensitive   = true
  default     = null
}
