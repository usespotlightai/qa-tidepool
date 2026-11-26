resource "spotlight_line" "incident-platform_delivery" {
  team_id = spotlight_team.incident-platform.id
  key     = "delivery"
  name    = "Delivery"
  role    = "delivery"

  repository {
    name  = local.repository
    setup = local.setup_command
  }

  source {
    repository = local.repository
    path       = "spotlight/line-incident-platform-delivery.tf"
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
    prompt      = file("${path.module}/prompts/incident-platform/delivery/triage.md")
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
        "The note names what the request leaves open or takes for granted.",
        "The run changed no file.",
        "The task went to Spec or Implementation only when a plan could be written against it.",
        "The note says whether the request is clear enough to plan, and the handover matches: Spec or Implementation if it is, a person if it is not.",
        "The note says whether the task duplicates an open task, and names that task if it does.",
        "The note does not plan the change.",
      ]
      sample        = 1
      min_agreement = 0.6
    }

    search {
      ceiling    = 30
      iterations = 1
    }
  }

  station {
    key         = "spec"
    name        = "Spec"
    kind        = "work"
    color       = "#5c66d9"
    description = "Turns the triaged request into a plan someone can build from."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/incident-platform/delivery/spec.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = []
    skills      = []
    passes_to   = ["implementation"]
    ends        = false

    judge {
      claims = [
        "The plan names the approach and why it beats the obvious alternative.",
        "The plan names the real files and functions to change.",
        "The plan says how to test the change and what is out of scope.",
        "Someone could implement the plan without going back to the requester.",
        "The plan does not reopen what the request wants.",
        "A decision that is not the agent's to make went to a person.",
      ]
      sample        = 1
      min_agreement = 0.6
    }
  }

  station {
    key         = "implementation"
    name        = "Implementation"
    kind        = "work"
    color       = "#edc12b"
    description = "Makes the change the spec describes, with tests, and pushes it."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/incident-platform/delivery/implementation.md")
    check       = local.check_command
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["checks"]
    skills      = []
    passes_to   = ["spec", "code-review"]
    ends        = false

    judge {
      claims = [
        "The change does what the spec describes, and no more.",
        "The change matches the surrounding code.",
        "The change adds tests that fail without it.",
        "The tests and the linter pass, and the change is pushed to the task's branch.",
        "The note says what changed, what was tested, and what the spec did not anticipate.",
        "A wrong spec went back to Spec, not into a different change.",
      ]
      sample        = 1
      min_agreement = 0.6
    }
  }

  station {
    key         = "code-review"
    name        = "Code Review"
    kind        = "work"
    color       = "#56b98d"
    description = "Reviews the change against the spec and opens the pull request."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/incident-platform/delivery/code-review.md")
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
        "The run read the task's spec (SPEC.md or the Spec station's note) and the diff before it handed over.",
        "The handover note either lists findings, each with a file and line, or says plainly that it found none.",
        "The handover goes to done only if the note lists no blocking finding, and otherwise to Implementation for a code fault or Spec for a plan fault.",
        "The run did not edit, commit or push any file in the repository.",
        "If the handover goes to done, the run opened a pull request or tried to.",
      ]
      sample        = 1
      min_agreement = 0.6
    }

    search {
      ceiling    = 30
      iterations = 1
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
    happening = "github.pull_request.conflicted"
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
    happening = "github.pull_request.merged"
    to        = "completed"
  }
}
