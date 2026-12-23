# Incidents: an alert of Grafana or Sentry opens a task here. The task ends after the fix is live and checked, not when
# its pull request merges.
resource "spotlight_line" "core_incident" {
  team_id = spotlight_team.core.id
  key     = "incident"
  name    = "Incident"
  role    = "incident"
  runners = [local.outside_production]

  working_copies = {
    store = "r2-qa" # those hosts keep their working copies here
  }

  repository {
    name  = local.repository
    image = "spotlight-runner:dev-claude-code" # those hosts have only the stock runner, with Node
    setup = local.setup_command
  }

  source {
    repository = local.repository
    path       = "spotlight/line-core-incident.tf"
  }

  search {
    enabled = false # round 11: its spend stays apart from the test
  }

  station {
    key       = "backlog"
    name      = "Backlog"
    kind      = "backlog"
    color     = "#a3a8b0"
    passes_to = ["investigate"]
  }

  station {
    key         = "investigate"
    name        = "Investigate"
    kind        = "work"
    color       = "#d9635c"
    description = "Finds what is broken in production and why."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/incident/investigate.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = concat(["open-tasks"], local.incident_tools)
    passes_to   = ["fix", "verify"]

    judge {
      claims = [
        "The note names the cause and the signal that shows it, or says that the cause is not proven.",
        "The note says who or what is affected, and since when.",
        "The run changed no file.",
      ]
    }
  }

  station {
    key         = "fix"
    name        = "Fix"
    kind        = "work"
    color       = "#edc12b"
    description = "Makes the smallest change that ends the incident, with a test."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/incident/fix.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["checks"]
    skills      = [spotlight_skill.core_tidepool-conventions.key]
    passes_to   = ["investigate", "code-review"]
  }

  station {
    key         = "code-review"
    name        = "Code Review"
    kind        = "work"
    color       = "#56b98d"
    description = "Reviews the fix and opens the pull request."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/incident/code-review.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["pull-request"]
    skills      = [spotlight_skill.core_tidepool-conventions.key]
    passes_to   = ["investigate", "fix"]
  }

  station {
    key         = "verify"
    name        = "Verify"
    kind        = "work"
    color       = "#5c66d9"
    description = "Checks that the incident is over and proposes which alerts to resolve."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/incident/verify.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = local.incident_tools
    passes_to   = ["investigate"]
    ends        = true

    judge {
      claims = [
        "The note shows with a signal from production that the incident is over, or says that it is not.",
        "The run proposed to resolve only alerts and incidents that this fix or recovery ended.",
      ]
    }
  }

  station {
    key   = "completed"
    name  = "Completed"
    kind  = "completed"
    color = "#a3a8b0"
  }

  reaction {
    happening = "github.pull_request.merged"
    to        = "verify"
  }

  reaction {
    happening = "github.checks.failed"
    to        = "fix"
  }

  reaction {
    happening = "github.pull_request.conflicted"
    to        = "fix"
  }

  reaction {
    happening = "github.pull_request.changes-requested"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.commented"
    to        = "code-review"
  }
}

locals {
  incident_tools = concat(
    [for name in ["list-incidents", "acknowledge-incident", "resolve-incident"] : spotlight_integration.tidepool.tools[name]],
    [for name in ["list-alerts", "query-metrics", "query-logs"] : spotlight_integration.grafana.tools[name]],
  )
}
