resource "spotlight_runner_pool" "dev-host" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "dev-host"
  labels       = [local.production_network]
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

# Round 11 multi-host Pando test: two pools share the R2 store r2-qa. r2-a has two VM hosts, r2-b one host on the
# dev stack's engine. Both start working copies from r2-base-v2, built on pando-host-b from r2-base-v1.
# Their tokens come from the hosts' own 0600 files at apply time and are sent write-only.
resource "spotlight_runner_pool" "r2-a" {
  workspace_id  = spotlight_workspace.tidepool-labs.id
  key           = "r2-a"
  labels        = [local.outside_production]
  token         = var.runner_pool_r2-a_token
  token_version = 1

  working_copies = {
    store = "r2-qa"
    base  = "r2-base-v2"
  }
}

resource "spotlight_runner_pool" "r2-b" {
  workspace_id  = spotlight_workspace.tidepool-labs.id
  key           = "r2-b"
  labels        = [local.outside_production]
  token         = var.runner_pool_r2-b_token
  token_version = 1

  working_copies = {
    store = "r2-qa"
    base  = "r2-base-v2"
  }
}

# Round 11 push-pool test: no hosts. For each run Spotlight calls the provision endpoint, a test provisioner on the dev
# stack's network (qa-report/tools/r11/push), which starts a one-run runner container. Only line r11-push names `push`.
# The signing secret comes from the provisioner's 0600 file at apply time and is sent write-only.
resource "spotlight_runner_pool" "push" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "push"
  labels       = ["push"]
  max_runs     = 4

  provision = {
    url            = "https://provision.dev.usespotlight.ai/spotlight"
    secret         = var.runner_pool_push_provision_secret
    secret_version = 1
    egress         = spotlight_egress.push.id
  }
}

# Round 11 push-pool egress test: `spotlight egress serve` on the dev stack's network (qa-report/tools/r11/push/egress-up.sh).
# The pool names it, so its runners get only the egress and a proxy credential, and the workspace's secrets are injected there.
resource "spotlight_egress" "push" {
  workspace_id  = spotlight_workspace.tidepool-labs.id
  key           = "push"
  url           = "https://egress.dev.usespotlight.ai"
  token         = var.egress_push_token
  token_version = 1
}

# Round 11 push-pool failure test: a second push pool with the same label, at its own path of the test provisioner.
# Pools are tried by key, so `push` is asked first and `push-b` after it, as when the first declines.
# It names no egress, so a run that injects workspace secrets must not go to it.
resource "spotlight_runner_pool" "push-b" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "push-b"
  labels       = ["push"]
  max_runs     = 4

  provision = {
    url            = "https://provision.dev.usespotlight.ai/spotlight-b"
    secret         = var.runner_pool_push_provision_secret
    secret_version = 1
  }
}
