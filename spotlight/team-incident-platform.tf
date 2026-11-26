resource "spotlight_team" "incident-platform" {
  workspace_id = spotlight_workspace.tidepool-labs.id
  key          = "incident-platform"
  name         = "Incident Platform"
}
