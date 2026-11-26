# Spotlight configuration for Incident Platform

This folder configures the Incident Platform team's Spotlight workspace
(`tidepool-labs`) as Terraform: the team, its Delivery and Review lines and their
stations (prompts in `prompts/`), the runner pool, and the GitHub OIDC trusts
that let CI plan and apply. Both lines work on `usespotlightai/qa-tidepool`.

Shared values (repository, setup and check commands) are in `locals.tf`.

## Variables

- `runner_pool_my-mac-pool_token` (optional, sensitive): the token the runner
  pool claims with. Left unset, Spotlight issues one when it creates the pool.
  In CI it is read from `TF_VAR_runner_pool_my-mac-pool_token` if you set it.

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

In CI (`.github/workflows/spotlight.yml`) the same `spotlight token` command
exchanges the job's OIDC token through the trusts: pull requests plan, pushes to
`main` apply.
