terraform {
  backend "http" {
    address        = "https://app.dev.usespotlight.ai/api/terraform/workspaces/tidepool-labs/states/default"
    lock_address   = "https://app.dev.usespotlight.ai/api/terraform/workspaces/tidepool-labs/states/default/lock"
    unlock_address = "https://app.dev.usespotlight.ai/api/terraform/workspaces/tidepool-labs/states/default/lock"
    lock_method    = "POST"
    unlock_method  = "DELETE"
    username       = "spotlight"
  }

  required_providers {
    spotlight = {
      source  = "usespotlightai/spotlight"
      version = "0.1.0-rc.15"
    }
  }
}
