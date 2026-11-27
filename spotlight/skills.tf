resource "spotlight_skill" "core_tidepool-conventions" {
  team_id = spotlight_team.core.id
  key     = "tidepool-conventions"
  files = {
    "SKILL.md" = file("${path.module}/skills/core/tidepool-conventions/SKILL.md")
  }
}

resource "spotlight_skill" "core_small-pull-requests" {
  team_id = spotlight_team.core.id
  key     = "small-pull-requests"
  files = {
    "SKILL.md" = file("${path.module}/skills/core/small-pull-requests/SKILL.md")
  }
}
