resource "spotlight_skill" "testf_deploy-runbook" {
  team_id = spotlight_team.core.id
  key     = "deploy-runbook"
  files = {
    "SKILL.md" = file("${path.module}/skills/testf/deploy-runbook/SKILL.md")
  }
}
