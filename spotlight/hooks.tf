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

# The deployer runs in the private network of production, so a Spotlight host in it carries these calls.
resource "spotlight_hook" "deploy-on-merge" {
  team_id = spotlight_team.core.id
  key     = "deploy-on-merge"
  on      = "pull-request.merged"
  match = {
    repositories = ["usespotlightai/qa-tidepool"]
    paths        = ["api/**", "web/**", "ingest/**", "probe/**"]
  }
  steps = [
    {
      name = "deploy"
      request = {
        url     = "${local.deployer_url}/hooks/spotlight"
        from    = "network"
        runners = [local.production_network]
      }
    },
  ]
  signing = {
    secret_wo         = var.deployer_hook_secret
    secret_wo_version = 1
  }
}

# Blocks when the deployer does not answer, because an unknown freeze is a freeze.
resource "spotlight_hook" "deploy-freeze" {
  team_id = spotlight_team.core.id
  key     = "deploy-freeze"
  on      = "pull-request.opening"
  match = {
    repositories = ["usespotlightai/qa-tidepool"]
    paths        = ["api/**", "web/**", "ingest/**", "probe/**"]
  }
  steps = [
    {
      name = "ask"
      request = {
        url     = "${local.deployer_url}/hooks/spotlight"
        from    = "network"
        runners = [local.production_network]
      }
    },
  ]
  signing = {
    secret_wo         = var.deployer_hook_secret
    secret_wo_version = 1
  }
  failure         = "block"
  timeout_seconds = 20
}
