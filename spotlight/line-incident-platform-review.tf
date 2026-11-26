resource "spotlight_line" "incident-platform_review" {
  team_id = spotlight_team.incident-platform.id
  key     = "review"
  name    = "Review"
  role    = "review"

  repository {
    name  = local.repository
    setup = local.setup_command
  }

  source {
    repository = local.repository
    path       = "spotlight/line-incident-platform-review.tf"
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
    passes_to = ["code-review"]
    ends      = false
  }

  station {
    key         = "code-review"
    name        = "Review"
    kind        = "work"
    color       = "#56b98d"
    description = "Reviews a pull request and comments on the lines it changes."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/incident-platform/review/code-review.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["review-comment", "review"]
    skills      = []
    passes_to   = []
    ends        = true

    judge {
      claims = [
        "Each finding is a comment on its line.",
        "Each finding starts with a severity that is not overstated.",
        "Each finding says what goes wrong, when, and what would fix it.",
        "The review requests changes only for a high finding.",
        "The run made no edit and pushed nothing.",
      ]
      sample        = 0.2
      min_agreement = 0.6
    }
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
    happening = "github.pull_request.closed-unmerged"
    to        = "completed"
  }

  reaction {
    happening = "github.pull_request.labelled"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.mentioned"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.merged"
    to        = "completed"
  }

  reviews {
    start   = "mentioned"
    mention = "@spotlight"
    label   = "spotlight"

    skip {
      spotlight = true
      drafts    = true
      authors   = []
    }
  }
}
