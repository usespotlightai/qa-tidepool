resource "spotlight_runner_pool" "dev-host" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "dev-host"
  labels       = []
  token        = var.runner_pool_dev-host_token
}

# Round 11 Pando test: a host on the dev stack's engine whose working copy hook keeps sandboxes in Pando volumes.
# Its token comes from the host's own env file at apply time; Terraform sends it write-only and keeps no copy.
resource "spotlight_runner_pool" "pando-host" {
  workspace_id  = spotlight_workspace.tidepool-labs.id
  key           = "pando-host"
  labels        = []
  token         = var.runner_pool_pando-host_token
  token_version = 1

  working_copies = {
    store = "pando-qa"
    base  = "base-v2" # built by `spotlight host base base-v2 --line core/r11-pando --from base-v1`
  }
}
