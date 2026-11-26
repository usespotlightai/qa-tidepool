variable "httpbin_test_token" {
  type      = string
  sensitive = true
}

# A throwaway token to check that runs can use a secret without seeing it.
resource "spotlight_secret" "httpbin_test_token" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "HTTPBIN_TEST_TOKEN"
  value_wo         = var.httpbin_test_token
  value_wo_version = 1
  bindings = [{
    host   = "httpbin.org"
    prefix = "Bearer "
  }]
}
