# Tidepool on ECS Fargate (Terraform)

A root-callable module that runs the four Tidepool containers (`api`, `web`, `ingest`, `probe`) on ECS Fargate behind an ALB. It uses only `aws_*` resources, so `terraform init` needs just the AWS provider. It does not create the VPC, NAT/VPC endpoints, ECR repositories, DNS records or remote state.

> **Validate only. Never run `terraform apply` (or `plan` against real AWS) from CI.** CI runs `terraform fmt -check -recursive`, `terraform init -backend=false` and `terraform validate`, which need no credentials.

## What it creates

- ECS cluster (Container Insights on by default), one Fargate task definition and service per container.
- ALB: HTTP listener forwarding to `web` (default) and `/webhooks/*` to `ingest`. When `certificate_arn` is set, HTTP redirects to an HTTPS listener (port 443) that carries the same routing.
- Security groups: ALB -> web (80) and ingest (8080) only. `api` (3000) accepts traffic from web, ingest and probe only. The ALB never reaches `api`, because `/api/*` goes through the web nginx proxy. Task egress is open.
- Cloud Map private DNS namespace (`<name>.local` by default) with `api.<ns>`. Web gets `API_UPSTREAM`, and ingest and probe get `TIDEPOOL_API_URL`, all `http://api.<ns>:3000`.
- Encrypted EFS with one access point each for api (`/data/tidepool.sqlite`) and ingest (`/data/ingest.sqlite`), mounted with TLS and IAM authorization.
- IAM: an execution role (ECR pull, writes to this module's log groups) and per-service task roles. Only api and ingest have a policy (EFS mount/write on their own access point).
- CloudWatch log groups `/ecs/<name>/<service>` with `log_retention_days`. Optional KMS encryption with `log_kms_key_id`.
- Eleven CloudWatch alarms (seven when `enable_container_insights = false`; see Alarms), unless `enable_alarms = false`.

## Required inputs

`name`, `vpc_id`, `public_subnet_ids` (>= 2), `private_subnet_ids` (>= 2), `image_api`, `image_web`, `image_ingest`, `image_probe` (full image URIs), `probe_config_json`. Optional: `certificate_arn`, `<service>_cpu`/`<service>_memory`, `web_desired_count` (default `1`, 1-10; see below), `api_rate_limit_max` (default `100`), `api_retention_days` (default `365`; lowering it prunes resolved incidents irreversibly at api startup, see RUNBOOK "Incident retention"), `ingest_default_service_id`, `ingest_retention_days` (default `30`; days ingest keeps resolved fingerprints, passed as `INGEST_RETENTION_DAYS`; `0` turns pruning off; negatives are rejected at plan time), `probe_log_format` (default `text`; text or json), `ingest_log_level` (default `info`; debug, info, warning or error), `ingest_health_check_path` (default `/healthz`), `web_health_check_path` (default `/`), `service_discovery_namespace`, `log_retention_days`, `log_kms_key_id`, `enable_alarms`, `enable_container_insights` (default `true`), `enable_execute_command` (default `false`), `efs_enable_backup` (default `true`), `alarm_sns_topic_arn`, `alarm_5xx_threshold`, `alarm_web_response_time_seconds` (default `2`), `alarm_api_cpu_percent` (default `80`), `alarm_api_memory_percent` (default `80`), `alb_deletion_protection` (default `true`), `alb_idle_timeout` (default `60`, seconds, 1-4000), `alb_drop_invalid_header_fields` (default `true`), `alb_ssl_policy` (default `ELBSecurityPolicy-TLS13-1-2-2021-06`, HTTPS listener only), `alb_access_logs_bucket`, `alb_access_logs_prefix`, `secret_key_secret_arn`, `pagerduty_webhook_secret_arn`, `pagerduty_api_token_secret_arn`, `tags`. See `variables.tf` and `examples/basic`.

`alb_idle_timeout` only raises the ALB limit. The web nginx `/api/` proxy has its own 60 second read timeout, so requests longer than that, such as large CSV exports, are still cut off there.

`alb_drop_invalid_header_fields` (default `true`) makes the ALB drop HTTP header fields with invalid names or values instead of forwarding them; existing deployments start dropping them on their next apply (an in-place update, the ALB is not replaced). Setting it to `false` restores forwarding.

To tear down an environment with `alb_deletion_protection = true`, first set it to `false` and run `terraform apply`, then `terraform destroy`.

## ALB access logs

Set `alb_access_logs_bucket` to the name of an existing S3 bucket to record requests that reach the ALB (off by default). `/api/*` requests are included, since they go through web; each entry has the client IP, URI and status. `alb_access_logs_prefix` is optional.

The module does not create the bucket or its policy. The bucket must be in the ALB's region, use SSE-S3 (KMS is not supported), and allow `s3:PutObject` on `arn:aws:s3:::BUCKET/[prefix/]AWSLogs/<account-id>/*` to the regional ELB account (or `logdelivery.elasticloadbalancing.amazonaws.com` in newer regions). Without that policy `terraform apply` fails with "Access Denied for bucket". Retention is the bucket owner's, through a lifecycle rule. Objects appear within about 5 minutes. Delivery failures have no CloudWatch metric.

## SQLite / EFS: single writer

SQLite is single-writer, so `api` and `ingest` run with `desired_count = 1`. Do not add autoscaling or raise the count. The services use `deployment_minimum_healthy_percent = 0` and `deployment_maximum_percent = 100`, so a deploy stops the old task before starting the new one. Never two writers share a file, and each deploy has a short outage.

`web_desired_count` (default `1`, a whole number from 1 to 10) scales web only. Web is stateless: it has no EFS volume and only proxies `/api/*` to api through `API_UPSTREAM`, so several web tasks can run side by side behind the ALB. api and ingest stay at one task because of the single writer above, and there is no count variable for them. Web keeps the ECS default deployment settings (minimum 100%, maximum 200%), so a web deploy starts new tasks before stopping old ones and has no outage. Each extra web task is billed and takes one more IP address in `private_subnet_ids`.

### EFS backups

`efs_enable_backup` (default `true`) creates an `aws_efs_backup_policy` with status `ENABLED`. Existing deployments get automatic backups on their next apply, which adds AWS Backup storage cost. Backups are crash-consistent file copies, not application-aware SQLite snapshots: the `-wal`/`-shm` files may be mid-transaction. Restore is through AWS Backup and has not been verified. Setting it to `false` removes the policy and disables automatic backups. The module has no alert for failed backup jobs; that needs an EventBridge or SNS rule on AWS Backup job state. To check after an apply: `aws efs describe-backup-policy --file-system-id <id>` returns `ENABLED`.

## Probe config

`probe_config_json` is passed as the env var `PROBE_CONFIG_JSON`, with `PROBE_CONFIG=/etc/probe/config.json`. The probe reads `PROBE_CONFIG_JSON` directly, so nothing needs to write it to a file; when it is non-blank it wins over `PROBE_CONFIG`. This module does not override the container command. `probe_log_format` is passed as `PROBE_LOG_FORMAT`; use `json` to query the probe's CloudWatch logs by field in Logs Insights.

## Known gaps

- The API has no authentication. It is reachable only inside the VPC, but the web proxy exposes `/api/*` through the public ALB. Add auth or restrict ALB ingress before real use.
- The ingest health check path is not in the shared contract. If ingest serves nothing on `ingest_health_check_path`, the ALB will mark it unhealthy forever.
- The web health check path defaults to `/`. If web serves nothing on `web_health_check_path`, the ALB will mark it unhealthy forever.

## Cost

An ALB, Fargate tasks, EFS and CloudWatch all bill continuously. The private subnets also need NAT gateways or VPC endpoints (ECR, logs, S3) for tasks to start; those are the caller's, and are often the largest line.

## Alarms

The module creates eleven alarms named `<name>-*` (listed in the `alarm_names` output). Set `enable_alarms = false` to create none. With `enable_container_insights = false` only seven are created (see the running-task alarms below).

**With no `alarm_sns_topic_arn` the alarms exist but notify nobody.** Pass a topic ARN that has a subscription reaching a person (email, chat or pager). The module does not create the topic. Both ALARM and OK transitions are sent to it.

To build your own alarms or dashboards, use the `target_group_arns` and `target_group_arn_suffixes` outputs (keys `web` and `ingest`, always populated, even with `enable_alarms = false`). The suffixes are the `TargetGroup` dimension of the `AWS/ApplicationELB` metrics; the `LoadBalancer` dimension also needs the ALB's `arn_suffix`, which the module does not output.

| Alarm | Fires when | Missing data |
| --- | --- | --- |
| `<name>-unhealthy-hosts-web`, `-ingest` | `UnHealthyHostCount` >= 1 for 5 consecutive minutes | not breaching |
| `<name>-running-tasks-api`, `-web`, `-ingest`, `-probe` | running tasks minus desired tasks < 0 for 5 consecutive minutes | breaching |
| `<name>-target-5xx` | `HTTPCode_Target_5XX_Count` >= `alarm_5xx_threshold` (default 5) in 5 minutes | not breaching |
| `<name>-elb-5xx` | `HTTPCode_ELB_5XX_Count` >= `alarm_5xx_threshold` (default 5) in 5 minutes | not breaching |
| `<name>-web-response-time` | web p95 `TargetResponseTime` >= `alarm_web_response_time_seconds` (default 2) for 5 consecutive minutes | not breaching |
| `<name>-api-cpu` | api `CPUUtilization` average >= `alarm_api_cpu_percent` (default 80) for 5 consecutive minutes | not breaching |
| `<name>-api-memory` | api `MemoryUtilization` average >= `alarm_api_memory_percent` (default 80) for 5 consecutive minutes | not breaching |

The 5-minute window rides out deploys: api and ingest stop the old task before starting the new one, so a deploy outage shorter than 5 minutes does not alarm. The running-task alarms use the `ECS/ContainerInsights` metrics, so they depend on Container Insights, which the cluster enables by default. With `enable_container_insights = false` (to save CloudWatch cost) the running-task alarms are not created, so api, web, ingest and probe have no running-below-desired alarm until it is turned on again. The api CPU and memory alarms use the `AWS/ECS` service metrics, not Container Insights. The 5xx alarm uses an absolute count rather than a rate because traffic is low with one task per service (per-task web traffic is lower still with `web_desired_count` > 1). The `elb-5xx` alarm fires when the ALB itself returns 5xx, for example when it cannot reach a target, which `target-5xx` does not count.

## ECS Exec (shell access)

Set `enable_execute_command = true` to enable ECS Exec on all four services and attach `ssmmessages:*Channel` permissions to the four task roles. Default is `false`; leave it off unless debugging. A shell on api or ingest can modify the SQLite database, since those task roles can write to EFS.

- Operators also need `ecs:ExecuteCommand` on their own IAM identity (not managed here).
- The private subnets need a route to `ssmmessages` (NAT or a VPC endpoint).
- The setting applies only to new tasks. After changing it, run `aws ecs update-service --force-new-deployment` per service; api and ingest see brief downtime (0%/100% deployment settings).
- No cluster-level session logging is configured; `ExecuteCommand` calls appear in CloudTrail.

## Secret key

`secret_key_secret_arn` (optional) is the ARN of a Secrets Manager secret containing the `TIDEPOOL_SECRET_KEY`. The secret must hold 32 bytes as hex (64 characters) or base64. If not set, `TIDEPOOL_SECRET_KEY` is omitted from the api task, and POST `/webhooks` and Slack channel creation return 503.

Create the secret with:
```
openssl rand -base64 32 | aws secretsmanager create-secret --name tidepool-secret-key --secret-string file:///dev/stdin
```

Then pass its ARN to the module. The execution role is granted `secretsmanager:GetSecretValue` for that ARN only. If a customer-managed KMS key encrypts the secret, add `kms:Decrypt` to the execution role policy.

Removing the key after webhooks or Slack channels exist stops the api task at startup (`ResourceInitializationError`). See RUNBOOK "Rotating TIDEPOOL_SECRET_KEY" for rotation.

## PagerDuty webhook secret

`pagerduty_webhook_secret_arn` (optional) is the ARN of a Secrets Manager secret containing the PagerDuty Webhooks V3 signing secret as a plain string. It is injected into the ingest task as `PAGERDUTY_WEBHOOK_SECRET`. The execution role gets `secretsmanager:GetSecretValue` on that ARN only. If the secret is encrypted with a customer-managed KMS key, grant `kms:Decrypt` on that key to the execution role. If not set, `PAGERDUTY_WEBHOOK_SECRET` is omitted and ingest answers 503 on PagerDuty webhooks. The secret is injected into ingest only, not the api.

## PagerDuty API token

`pagerduty_api_token_secret_arn` (optional) is the ARN of a Secrets Manager secret containing the PagerDuty REST API token as a plain string. It is injected into the ingest task as `PAGERDUTY_API_TOKEN`. The execution role gets `secretsmanager:GetSecretValue` on that ARN only. If the secret is encrypted with a customer-managed KMS key, grant `kms:Decrypt` on that key to the execution role. If not set, `PAGERDUTY_API_TOKEN` is omitted and the PagerDuty service sync stays off (ingest logs `pagerduty.sync_disabled` at startup). The token is injected into ingest only. After applying and deploying ingest, `pagerduty.sync_done` is logged at startup and nightly; `pagerduty.sync_failed` or a task that fails to start with a secret-retrieval error points to a bad ARN or a missing IAM or KMS permission.

## CloudWatch Logs encryption

By default, log groups use AWS-managed encryption. To encrypt with a customer-managed KMS key, pass the key ARN as `log_kms_key_id`. The module does not create the key or its policy — both are the caller's responsibility.

The KMS key policy must allow the CloudWatch Logs service principal `logs.<region>.amazonaws.com` to use:
- `kms:Encrypt*`, `kms:Decrypt*`, `kms:ReAdjustLog*`, `kms:GenerateDataKey*`, `kms:Describe*`

Optionally scope the permission with an `aws:kms:EncryptionContext:aws:logs:arn` condition on `arn:aws:logs:<region>:<account>:log-group:/ecs/<name>/*`.

**Note:** The key must exist in the same AWS region as the log group. Setting a key on an existing log group encrypts only new log data; existing data remains encrypted with the previous key (or unencrypted if newly added).
