# QA round 7: a lab line that sets up the conditions of Spotlight's usage detectors on purpose
# (slow setup, retry loop, rediscovery, wasted order, context pressure, cost outlier, ineffective memory).
resource "spotlight_line" "core_lab" {
  team_id = spotlight_team.core.id
  key     = "lab"
  name    = "Lab"
  role    = "lab"

  repository {
    name  = local.repository
    image = local.runner_image
    # Slow-setup fix (QA round 7): the lab's stations read and write docs and review code; none
    # builds or tests, so the cold install of npm, pip and Go modules is gone. What's left only
    # bundles the API, web and CLI source and the OpenAPI file into 16 parts for the Heavy station (context-pressure).
    # Round 10 (R10-14): the bundle is excluded in .git/info/exclude, so a run's diff leaves it out
    # on every commit a run or replay starts from.
    setup = <<-EOT
      mkdir -p .lab-bundle .git/info
      grep -qxF '/.lab-bundle/' .git/info/exclude 2>/dev/null || echo '/.lab-bundle/' >> .git/info/exclude
      { find api/src web/src cli/src -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' | sort; echo api/openapi.yaml; } | while read -r f; do printf '\n## %s\n\n' "$f"; cat "$f"; done > .lab-bundle/all.md
      awk -v n="$(( ($(wc -l < .lab-bundle/all.md) + 15) / 16 ))" '{ print > (".lab-bundle/part-" (int((NR - 1) / n) + 1) ".md") }' .lab-bundle/all.md
      rm .lab-bundle/all.md
    EOT
  }

  source {
    repository = local.repository
    path       = "spotlight/line-core-lab.tf"
  }

  # Round 10 (improvement loop end to end on Pricey's cost-outlier): calibration and checks
  # replay under this ceiling.
  replay_check {
    max_regressions = 0
    ceiling         = 21 # round 10: R10-18 live check, a Pricey calibration needs about $20.03 with judging (R10-21)
    currency        = "USD"
    min_gain        = 0.1
  }

  # Round 10: no scheduled searches (a person starts the pattern search). Pricey's search,
  # its calibration included, plans about $22.59, so the ceiling leaves room above it.
  search {
    enabled                = false # round 11: idle QA line; its spend stays apart from the run
    ceiling                = 30
    monthly_ceiling        = 100 # round 10: $36.89 committed in Jan, next search plans $30 (R10-23 live check)
    canary_monthly_ceiling = 30
    period                 = "365d"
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
    passes_to = ["glossary", "heavy", "pricey", "fixes", "terms"]
    ends      = false
  }

  station {
    key         = "glossary"
    name        = "Glossary"
    kind        = "work"
    color       = "#5c66d9"
    description = "Adds one term to the docs glossary."
    harness     = "claude-code"
    model       = "haiku"
    effort      = "low"
    prompt      = file("${path.module}/prompts/core/lab/glossary.md")
    diffs       = false
    decisions   = false
    memories    = false
    tools       = []
    skills      = []
    passes_to   = ["fixes"]
    ends        = false
  }

  station {
    key         = "heavy"
    name        = "Heavy"
    kind        = "work"
    color       = "#d9775c"
    description = "Answers a question about the API from its source."
    harness     = "claude-code"
    model       = "claude-haiku-4-5"
    effort      = "low"
    prompt      = file("${path.module}/prompts/core/lab/heavy.md")
    diffs       = false
    decisions   = false
    memories    = false
    tools       = []
    skills      = []
    passes_to   = []
    ends        = false
  }

  station {
    key         = "pricey"
    name        = "Pricey"
    kind        = "work"
    color       = "#edc12b"
    description = "Reviews one file of the API."
    harness     = "claude-code"
    model       = "opus"
    effort      = "high"
    prompt      = file("${path.module}/prompts/core/lab/pricey.md")
    diffs       = false
    decisions   = false
    memories    = false
    tools       = []
    skills      = []
    passes_to   = []
    ends        = false

    # Round 10: what a good review note makes true, so replays can be scored.
    judge {
      claims = [
        "The note says what the named file does.",
        "The note names one concrete risk in that file.",
        "The note names one test that is missing for that file.",
        "The run changed no file.",
      ]
    }
  }

  # Ineffective memory, second try (R7-11): a fresh station gets 10 runs before a wrong memory exists,
  # so the detector has a before/after baseline on the same setup.
  station {
    key         = "terms"
    name        = "Terms"
    kind        = "work"
    color       = "#8a5cd9"
    description = "Adds one term to the docs glossary (fresh station for the memory lab)."
    harness     = "claude-code"
    model       = "haiku"
    effort      = "low"
    prompt      = file("${path.module}/prompts/core/lab/glossary.md")
    diffs       = false
    decisions   = false
    memories    = false
    tools       = []
    skills      = []
    passes_to   = []
    ends        = false
  }

  station {
    key         = "fixes"
    name        = "Fixes"
    kind        = "work"
    color       = "#56b98d"
    description = "Takes the line's maintenance tasks: removes a pattern's cause and opens the pull request."
    harness     = "claude-code"
    prompt      = file("${path.module}/prompts/core/lab/fixes.md")
    diffs       = true
    decisions   = true
    memories    = true
    tools       = ["pull-request"]
    skills      = []
    passes_to   = []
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

  # The detectors surface what they find only on a line with maintenance on. Fixes go to a
  # general station: the Glossary station only writes entries and refused maintenance tasks.
  maintenance {
    station = "fixes"
    file    = "automatic"
    # Round 10: a person starts searches, and a config fix runs as a canary before merge.
    search = "ask"

    canary {
      enabled     = true
      share       = 0.5
      margin      = 0.05
      harm_margin = 0.1
      window      = "14d"
      on_pass     = "suggest"
    }
  }
}
