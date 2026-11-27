# Pull requests that change the Spotlight configuration are asked about before
# they open. Created only when the endpoint is set, because the team has none yet.
resource "spotlight_hook" "spotlight-config-needs-review" {
  count   = var.spotlight_review_hook_url == "" ? 0 : 1
  team_id = spotlight_team.core.id
  key     = "spotlight-config-needs-review"
  on      = "pull-request.opening"
  match = {
    paths = ["spotlight/**"]
  }
  steps = [
    {
      name = "review"
      request = {
        url = var.spotlight_review_hook_url
      }
    },
  ]
  signing = {
    oidc = { audience = var.spotlight_review_hook_url }
  }
  failure         = "block"
  timeout_seconds = 20
}
