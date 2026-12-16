# The replay judge is a required team setting (Spotlight #1428); Spotlight has no default judge.
# A judge profile carries no MCP servers, secrets or native tool settings: a judge only reads the run it judges.
resource "spotlight_harness_profile" "core_judge" {
  team_id = spotlight_team.core.id
  key     = "judge"
}

# Leon, 16 Dec: qa-tidepool judges on opus 5.5 at medium effort.
resource "spotlight_team_judge" "core" {
  team_id = spotlight_team.core.id
  harness = "claude-code"
  profile = spotlight_harness_profile.core_judge.key
  model   = "claude-opus-5-5"
  effort  = "medium"
}
