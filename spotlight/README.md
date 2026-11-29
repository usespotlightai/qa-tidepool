# Spotlight configuration for Core

This folder configures the Core team's Spotlight workspace (`tidepool-labs`) as
Terraform: the team, its Delivery and Review lines and their stations (prompts
in `prompts/core/`), two skills (`skills/core/`), the `dev-host` runner pool,
a hook for pull requests that change `spotlight/**`, and the GitHub OIDC trusts
that let CI plan and apply. Both lines work on `usespotlightai/qa-tidepool`.

Shared values (repository, setup and check commands) are in `locals.tf`. Every
work station has a judge with claims that scores replays (live runs are never
judged), and each line has a `replay_check` that CI uses to reject regressions.
The Delivery line turns on maintenance at Implementation, with `file = "ask"`:
a person files the patterns of corrections that Spotlight finds.

## Variables

- `runner_pool_dev-host_token` (optional, sensitive): the token the runner pool
  claims with. Left unset, Spotlight issues one. Read from
  `TF_VAR_runner_pool_dev-host_token` if you set it.
- `spotlight_review_hook_url` (optional): an HTTPS endpoint asked before a pull
  request that changes `spotlight/**` opens. Empty creates no hook. In CI it is
  the repository variable `SPOTLIGHT_REVIEW_HOOK_URL`.

## Plan and apply

Spotlight keeps the Terraform state (`backend "http"` in `terraform.tf`).
Terraform reads its token from `TF_HTTP_PASSWORD`:

```
spotlight login
export TF_HTTP_PASSWORD=$(spotlight token)
terraform init
terraform plan
terraform apply   # a person applies; agents never do
```

In CI (`spotlight/spotlight.yml.template`, to be copied to `.github/workflows/spotlight.yml`) the same `spotlight token` command
exchanges the job's OIDC token through the trusts: pull requests plan and check
stations for regressions, pushes to `main` apply. The trusts themselves are
changed by an admin, not by CI.

## Operations

No error tracking, metrics or alerting tool is connected yet. The prompts ask
each station to name, add and check production signals; connect a tool (an
integration, a webhook that opens tasks at `triage`, and its skill) once the
team picks one.
