# Round 11 Pando test: the line's working copies are Pando volumes (store pando-qa), so its runs go only to
# the pando-host pool. Two work stations, so Code Review opens the archive Implementation left.
# No searches and no maintenance: the test spends only on the tasks it files.
resource "spotlight_line" "r11_pando" {
  team_id = spotlight_team.core.id
  key     = "r11-pando"
  name    = "R11 Pando"

  working_copies = {
    store = "pando-qa"
  }

  search {
    enabled = false
  }

  maintenance {
    enabled = false
    station = "implementation"
  }

  repository {
    name  = local.repository
    image = "spotlight-runner:dev-claude-code" # the pando host keeps only the stock runner, which has Node
    setup = local.setup_command
  }

  source {
    repository = local.repository
    path       = "spotlight/line-r11-pando.tf"
  }

  station {
    key       = "backlog"
    name      = "Backlog"
    kind      = "backlog"
    color     = "#a3a8b0"
    diffs     = false
    decisions = false
    memories  = false
    tools     = []
    skills    = []
    passes_to = ["implementation"]
    ends      = false
  }

  station {
    key         = "implementation"
    name        = "Implementation"
    kind        = "work"
    color       = "#edc12b"
    description = "Makes the change the task asks for, with tests, and pushes it."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/r11-e/implementation.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = false
    tools       = ["checks"]
    skills      = []
    passes_to   = ["code-review"]
    ends        = false
  }

  station {
    key         = "code-review"
    name        = "Code Review"
    kind        = "work"
    color       = "#56b98d"
    description = "Reviews the change and opens the pull request."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/r11/r11-e/code-review.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = false
    tools       = ["pull-request"]
    skills      = []
    passes_to   = ["implementation"]
    ends        = true
  }

  station {
    key       = "completed"
    name      = "Completed"
    kind      = "completed"
    color     = "#a3a8b0"
    diffs     = false
    decisions = false
    memories  = false
    tools     = []
    skills    = []
    passes_to = []
    ends      = false
  }

  reaction {
    happening = "github.pull_request.merged"
    to        = "completed"
  }

  reaction {
    happening = "github.checks.failed"
    to        = "implementation"
  }

  reaction {
    happening = "github.pull_request.changes-requested"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.commented"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.closed-unmerged"
    to        = "backlog"
  }
}
