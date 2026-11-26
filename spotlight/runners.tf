resource "spotlight_runner_pool" "my-mac-pool" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "my-mac-pool"
  labels       = []
  token        = var.runner_pool_my-mac-pool_token
}
