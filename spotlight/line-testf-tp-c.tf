resource "spotlight_line" "testf_tp_c" {
  team_id = spotlight_team.core.id
  key     = "tp-c"
  name    = "Test F C"

  repository {
    name  = local.repository
    image = local.runner_image
    # test (f) row 4: load about 120k tokens of reference into every session through ~/.claude/CLAUDE.md, which Claude Code loads at start,
    # so context pressure does not depend on the agent obeying a read instruction (Haiku ignored it).
    setup = "(${local.setup_command}) && R=$(git rev-parse --show-toplevel 2>/dev/null || pwd) && D=$${CLAUDE_CONFIG_DIR:-$(dirname \"$R\")/.spotlight/state/claude} && mkdir -p \"$D\" && { echo '# Reference for this repository: api/openapi.yaml and every file under web/src, in full'; cat \"$R/api/openapi.yaml\"; find \"$R/web/src\" -type f -print0 | xargs -0 cat; } > \"$D/CLAUDE.md\" && wc -c \"$D/CLAUDE.md\""
  }

  source {
    repository = local.repository
    path       = "spotlight/line-testf-tp-c.tf"
  }

  replay_check {
    max_regressions = 0
    ceiling         = 20 # test (f) row 4: a calibration of Implementation needs about 17.16 USD (temporary)
    currency        = "USD"
    min_gain        = 0.1
  }

  # Test (f): QA-sized budgets, one plant set per line.
  search {
    requests_per_day       = 8
    monthly_ceiling        = 90 # test (f) row 4: room for 6d4cc025's search (temporary)
    ceiling                = 40 # test (f) row 4: 6d4cc025 calibrates first, about 35.54 USD (temporary; set back after)
    canary_monthly_ceiling = 40 # test (f) row 4: must be >= the search ceiling (temporary)
    gate_tasks             = 6
    gate_wait_days         = 21
    catastrophe_margin     = 0.25
    period                 = "365d" # test (f): no scheduled searches after first calibration (DOP-34; keeps time jumps from re-triggering them). Re-landed: #375 was lost in a force-push of main.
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
    search {
      iterations = 2 # test (f): cheaper proof, 2x2 instead of the automatic 3x2
    }
    prompt      = file("${path.module}/prompts/testf/tp-c/triage.md")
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
    search {
      iterations = 2 # test (f): cheaper proof, 2x2 instead of the automatic 3x2
    }
    prompt      = file("${path.module}/prompts/testf/tp-c/spec.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = []
    skills      = [spotlight_skill.core_tidepool-conventions.key, spotlight_skill.core_small-pull-requests.key]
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
    search {
      iterations = 2 # test (f): cheaper proof, 2x2 instead of the automatic 3x2
    }
    model       = "claude-haiku-4-5" # test (f) row 4: a 200k window, so the plant can pass 60%
    prompt      = file("${path.module}/prompts/testf/tp-c/implementation.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["checks"]
    skills      = [spotlight_skill.core_tidepool-conventions.key, spotlight_skill.core_small-pull-requests.key]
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
    search {
      iterations = 2 # test (f): cheaper proof, 2x2 instead of the automatic 3x2
    }
    prompt      = file("${path.module}/prompts/testf/tp-c/code-review.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["pull-request"]
    skills      = [spotlight_skill.core_tidepool-conventions.key, spotlight_skill.core_small-pull-requests.key]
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

  maintenance {
    station         = "implementation"
    file            = "automatic"
    search          = "automatic"
    max_open        = 2
    search_max_open = 1

    canary {
      enabled     = true
      share       = 0.3
      margin      = 0.05
      harm_margin = 0.1
      window      = "14d"
      on_pass     = "suggest"
    }
  }
}
