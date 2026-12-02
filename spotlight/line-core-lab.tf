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
    # A cold install of all three toolchains on every run.
    setup = <<-EOT
      npm cache clean --force
      npm ci --ignore-scripts
      (cd ingest && python3 -m venv .venv && .venv/bin/pip install -q --no-cache-dir -e '.[dev]')
      (cd probe && go clean -modcache && go build ./...)
    EOT
  }

  source {
    repository = local.repository
    path       = "spotlight/line-core-lab.tf"
  }

  search {
    enabled         = false
    ceiling         = 5
    monthly_ceiling = 30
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
    passes_to = ["glossary", "heavy", "pricey"]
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
    passes_to   = []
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
    model       = "haiku"
    effort      = "low"
    prompt      = file("${path.module}/prompts/core/lab/pricey.md")
    diffs       = false
    decisions   = false
    memories    = false
    tools       = []
    skills      = []
    passes_to   = []
    ends        = false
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

  # The detectors surface what they find only on a line with maintenance on.
  maintenance {
    station = "glossary"
    file    = "automatic"
  }
}
