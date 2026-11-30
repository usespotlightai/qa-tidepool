resource "spotlight_team" "core" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "core"
  name         = "Core"
}
