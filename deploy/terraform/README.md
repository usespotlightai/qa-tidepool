# Tidepool on ECS Fargate (Terraform)

A root-callable module that runs the four Tidepool containers (`api`, `web`, `ingest`, `probe`) on ECS Fargate behind an ALB. It uses only `aws_*` resources, so `terraform init` needs just the AWS provider. It does not create the VPC, NAT/VPC endpoints, ECR repositories, DNS records or remote state.

> **Validate only. Never run `terraform apply` (or `plan` against real AWS) from CI.** CI runs `terraform fmt -check -recursive`, `terraform init -backend=false` and `terraform validate`, which need no credentials.

## What it creates

- ECS cluster (Container Insights on), one Fargate task definition and service per container.
- ALB: HTTP listener forwarding to `web` (default) and `/webhooks/*` to `ingest`. When `certificate_arn` is set, HTTP redirects to an HTTPS listener (port 443) that carries the same routing.
- Security groups: ALB -> web (80) and ingest (8080) only. `api` (3000) accepts traffic from web, ingest and probe only. The ALB never reaches `api`, because `/api/*` goes through the web nginx proxy. Task egress is open.
- Cloud Map private DNS namespace (`<name>.local` by default) with `api.<ns>`. Web gets `API_UPSTREAM`, and ingest and probe get `TIDEPOOL_API_URL`, all `http://api.<ns>:3000`.
- Encrypted EFS with one access point each for api (`/data/tidepool.sqlite`) and ingest (`/data/ingest.sqlite`), mounted with TLS and IAM authorization.
- IAM: an execution role (ECR pull, writes to this module's log groups) and per-service task roles. Only api and ingest have a policy (EFS mount/write on their own access point).
- CloudWatch log groups `/ecs/<name>/<service>` with `log_retention_days`.

## Required inputs

`name`, `vpc_id`, `public_subnet_ids` (>= 2), `private_subnet_ids` (>= 2), `image_api`, `image_web`, `image_ingest`, `image_probe` (full image URIs), `probe_config_json`. Optional: `certificate_arn`, `<service>_cpu`/`<service>_memory`, `ingest_default_service_id`, `ingest_health_check_path` (default `/healthz`), `service_discovery_namespace`, `log_retention_days`, `tags`. See `variables.tf` and `examples/basic`.

## SQLite / EFS: single writer

SQLite is single-writer, so `api` and `ingest` run with `desired_count = 1`. Do not add autoscaling or raise the count. The services use `deployment_minimum_healthy_percent = 0` and `deployment_maximum_percent = 100`, so a deploy stops the old task before starting the new one. Never two writers share a file, and each deploy has a short outage.

## Probe config

`probe_config_json` is passed as the env var `PROBE_CONFIG_JSON`, with `PROBE_CONFIG=/etc/probe/config.json`. The probe reads `PROBE_CONFIG_JSON` directly, so nothing needs to write it to a file; when it is non-blank it wins over `PROBE_CONFIG`. This module does not override the container command.

## Known gaps

- The API has no authentication. It is reachable only inside the VPC, but the web proxy exposes `/api/*` through the public ALB. Add auth or restrict ALB ingress before real use.
- The ingest health check path is not in the shared contract. If ingest serves nothing on `ingest_health_check_path`, the ALB will mark it unhealthy forever.

## Cost

An ALB, Fargate tasks, EFS and CloudWatch all bill continuously. The private subnets also need NAT gateways or VPC endpoints (ECR, logs, S3) for tasks to start; those are the caller's, and are often the largest line.

## Suggested alarms (caller's)

ALB target group `UnHealthyHostCount` for web and ingest, and ECS `RunningTaskCount` below desired. This module adds none.
