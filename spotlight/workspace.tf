resource "spotlight_workspace" "tidepool-labs" {
  name = "Tidepool Labs"
  slug = "tidepool-labs"
}

resource "spotlight_oidc_trust" "github-apply" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "github-apply"
  issuer       = "https://token.actions.githubusercontent.com"
  audience     = "spotlight"
  subject      = "repo:usespotlightai@318774664/qa-tidepool@1473024857:ref:refs/heads/main"
  claims = {
    repository_id       = "1473024857"
    repository_owner_id = "318774664"
  }
  scopes           = ["configure", "secrets", "runners"]
  lifetime_minutes = 60
}

resource "spotlight_oidc_trust" "github-pull-requests" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "github-pull-requests"
  issuer       = "https://token.actions.githubusercontent.com"
  audience     = "spotlight"
  subject      = "repo:usespotlightai@318774664/qa-tidepool@1473024857:pull_request"
  claims = {
    repository_id       = "1473024857"
    repository_owner_id = "318774664"
  }
  scopes           = ["plan"]
  lifetime_minutes = 15
}
