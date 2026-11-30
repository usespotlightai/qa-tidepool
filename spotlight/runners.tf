resource "spotlight_runner_pool" "dev-host" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "dev-host"
  labels       = []
  token        = var.runner_pool_dev-host_token
}
