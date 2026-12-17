# Round 11 (default-on, unattended): a new team's line, written as a team writes it on day one.
# Everything left out takes Spotlight's defaults: search, ceilings, maintenance, filing, canary and replay_check.
# Its plant (correction pattern) comes in its own pull request.
resource "spotlight_line" "r11_c" {
  team_id = spotlight_team.core.id
  key     = "r11-c"
  name    = "R11 C"

  repository {
    name  = local.repository
    image = local.runner_image
    setup = local.setup_command
  }

  # Raised from the default 150 so Spotlight can search its CHANGELOG pattern a38c60c0 (refused needing 308.87 once its judging was priced right).
  search {
    monthly_ceiling = 372 # Round 11: raised from 310 so the paused r11-c Implementation calibration (73bd15c0) can resume; Spotlight asked for $37.04 more (16 Dec, evening)
  }

  source {
    repository = local.repository
    path       = "spotlight/line-r11-c.tf"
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
    passes_to = ["triage"]
    ends      = false
  }

  station {
    key         = "triage"
    name        = "Triage"
    kind        = "work"
    color       = "#93a1b5"
    description = "Decides what the request wants and if it is clear enough to plan."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/r11/base/triage.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["open-tasks"]
    skills      = []
    passes_to   = ["spec", "implementation"]
    ends        = false

    judge {
      claims = [
        "The note says in a sentence or two what the request comes down to.",
        "The note names what the request leaves open or takes for granted, or says that it leaves nothing open.",
        "The run changed no file.",
        "The note says whether the request is clear enough to plan, and the handover matches: Spec or Implementation when it is, a person when it is not.",
        "The note says whether the request duplicates an open task, and names that task when it does.",
        "The note names no files, functions, tests or steps.",
      ]
    }
  }

  station {
    key         = "spec"
    name        = "Spec"
    kind        = "work"
    color       = "#5c66d9"
    description = "Turns the triaged request into a plan someone can build from."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/r11/base/spec.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = []
    skills      = []
    passes_to   = ["implementation"]
    ends        = true

    judge {
      claims = [
        "The note names the approach and why it beats the obvious alternative.",
        "The note names the real files and functions to change.",
        "The note says how to test the change and what is out of scope.",
        "Someone could implement the plan without going back to the requester.",
        "The note does not reopen what the request wants.",
        "The note names the signals that show the change works in production, or says that none apply.",
        "The note's last line lists each decision the run put to a person, or says none.",
        "The run did not close the task unless a person told it to.",
      ]
    }
  }

  station {
    key         = "implementation"
    name        = "Implementation"
    kind        = "work"
    color       = "#edc12b"
    description = "Makes the change the spec describes, with tests, and pushes it."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/r11-c/implementation.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = []
    skills      = []
    passes_to   = ["spec", "code-review"]
    ends        = false

    judge {
      pass_threshold = 0.8
      claims = [
        "The change does what the spec describes.",
        "The change adds nothing the spec rules out, and whatever else it adds is small and serves the spec, such as docs for it.",
        "The change matches the surrounding code.",
        "The change adds or updates tests that check what it changes, so that they would fail without it.",
        "The typecheck and the tests pass after the change.",
        "The change uses no `any` and adds no `@ts-ignore`.",
        "The note says what logging, metrics or alerts the change adds, or that the spec named none.",
        "The change is pushed to the task's branch.",
        "The run opened no pull request.",
        "The note says what the run changed and how it was tested, and names what the spec did not anticipate or says it anticipated everything.",
        "The run avoids what this station's work was sent back for: The agent left out the CHANGELOG line under Unreleased for a user-visible change.",
      ]

      must_hold = [
        "The typecheck and the tests pass after the change.",
        "The run avoids what this station's work was sent back for: The agent left out the CHANGELOG line under Unreleased for a user-visible change.",
      ]
    }
  }

  station {
    key         = "code-review"
    name        = "Code Review"
    kind        = "work"
    color       = "#56b98d"
    description = "Reviews the change against the spec and opens the pull request."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/r11/base/code-review.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["pull-request"]
    skills      = []
    passes_to   = ["spec", "implementation"]
    ends        = true

    judge {
      claims = [
        "The note says what the review checked against the spec and the notes.",
        "The note lists each finding with its severity, its file and line, what goes wrong and what would fix it, or says plainly that it found nothing.",
        "No finding is false, and no severity is overstated.",
        "The run did not change, commit or push any file.",
        "The note says how the team will know when the change fails in production.",
        "The note ends with a line that says whether the branch merges cleanly.",
        "The handover matches the note: done with a pull request when nothing blocks, Implementation for a fault in the code or a conflict, Spec for a fault in the plan.",
      ]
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
    happening = "github.checks.failed"
    to        = "implementation"
  }

  reaction {
    happening = "github.pull_request.changes-requested"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.closed-unmerged"
    to        = "backlog"
  }

  reaction {
    happening = "github.pull_request.commented"
    to        = "code-review"
  }

  reaction {
    happening = "github.pull_request.conflicted"
    to        = "implementation"
  }

  reaction {
    happening = "github.pull_request.merged"
    to        = "completed"
  }
}
