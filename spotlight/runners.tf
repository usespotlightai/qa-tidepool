resource "spotlight_runner_pool" "dev-host" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "dev-host"
  labels       = []
  token        = var.runner_pool_dev-host_token
}

# Round 11 Pando test: a host on the dev stack's engine whose working copy hook keeps sandboxes in Pando volumes.
# No token here: Spotlight issues one when it creates the pool, and it goes only into the host's start.
resource "spotlight_runner_pool" "pando-host" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "pando-host"
  labels       = []

  working_copies = {
    store = "pando-qa"
  }
}
