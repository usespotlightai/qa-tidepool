variable "name" {
  type        = string
  description = "Name prefix for all resources (used in ALB and target group names, which are limited to 32 characters)."

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,22}[a-z0-9]$", var.name))
    error_message = "name must be 2-24 characters: lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen."
  }
}

variable "vpc_id" {
  type        = string
  description = "ID of the existing VPC to deploy into."
}

variable "public_subnet_ids" {
  type        = list(string)
  description = "Public subnets for the ALB (at least 2, in different AZs)."

  validation {
    condition     = length(var.public_subnet_ids) >= 2
    error_message = "public_subnet_ids needs at least 2 subnets."
  }
}

variable "private_subnet_ids" {
  type        = list(string)
  description = "Private subnets for the tasks and EFS mount targets (at least 2). They need a route to ECR and CloudWatch Logs (NAT or VPC endpoints), and to ssmmessages when enable_execute_command is true."

  validation {
    condition     = length(var.private_subnet_ids) >= 2
    error_message = "private_subnet_ids needs at least 2 subnets."
  }
}

variable "image_api" {
  type        = string
  description = "Full image URI for the api container."
}

variable "image_web" {
  type        = string
  description = "Full image URI for the web container."
}

variable "image_ingest" {
  type        = string
  description = "Full image URI for the ingest container."
}

variable "image_probe" {
  type        = string
  description = "Full image URI for the probe container."
}

variable "certificate_arn" {
  type        = string
  description = "ACM certificate ARN. When set, an HTTPS listener is created and HTTP redirects to it."
  default     = null
}

variable "alb_ssl_policy" {
  type        = string
  description = "SSL negotiation policy for the HTTPS listener. Only used when certificate_arn is set."
  default     = "ELBSecurityPolicy-TLS13-1-2-2021-06"
}

variable "api_cpu" {
  type        = number
  description = "Fargate CPU units for api."
  default     = 256

  validation {
    condition     = contains([256, 512, 1024, 2048, 4096], var.api_cpu)
    error_message = "api_cpu must be a valid Fargate value: 256, 512, 1024, 2048 or 4096."
  }
}

variable "api_memory" {
  type        = number
  description = "Fargate memory (MiB) for api; must be a valid combination with api_cpu."
  default     = 512
}

variable "api_rate_limit_max" {
  type        = number
  description = "API rate limit: maximum requests per minute per client IP. Applies to all callers. /healthz is exempt."
  default     = 100

  validation {
    condition     = var.api_rate_limit_max > 0 && var.api_rate_limit_max == floor(var.api_rate_limit_max)
    error_message = "api_rate_limit_max must be a positive integer."
  }
}

variable "api_retention_days" {
  type        = number
  description = "Incident retention in days, passed to the api as TIDEPOOL_RETENTION_DAYS. WARNING: lowering it makes the api prune resolved incidents older than this on its first tick at startup (up to 100 per tick, oldest first). That is irreversible except from a file-copy backup of the EFS sqlite db, so back up first (RUNBOOK 'Incident retention'). No value disables retention."
  default     = 365

  validation {
    condition     = var.api_retention_days > 0 && var.api_retention_days == floor(var.api_retention_days)
    error_message = "api_retention_days must be a positive integer."
  }
}

variable "ingest_retention_days" {
  type        = number
  description = "Days ingest keeps resolved fingerprints, passed to ingest as INGEST_RETENTION_DAYS. 0 turns pruning off."
  default     = 30

  validation {
    condition     = var.ingest_retention_days >= 0 && var.ingest_retention_days == floor(var.ingest_retention_days)
    error_message = "ingest_retention_days must be a non-negative integer (0 turns pruning off)."
  }
}

variable "web_cpu" {
  type        = number
  description = "Fargate CPU units for web."
  default     = 256

  validation {
    condition     = contains([256, 512, 1024, 2048, 4096], var.web_cpu)
    error_message = "web_cpu must be a valid Fargate value: 256, 512, 1024, 2048 or 4096."
  }
}

variable "web_memory" {
  type        = number
  description = "Fargate memory (MiB) for web; must be a valid combination with web_cpu."
  default     = 512
}

variable "web_desired_count" {
  type        = number
  description = "Number of web tasks (1-10). Web is stateless; api and ingest always run one task (SQLite single writer)."
  default     = 1

  validation {
    condition     = var.web_desired_count >= 1 && var.web_desired_count <= 10 && floor(var.web_desired_count) == var.web_desired_count
    error_message = "web_desired_count must be a whole number from 1 to 10."
  }
}

variable "ingest_cpu" {
  type        = number
  description = "Fargate CPU units for ingest."
  default     = 256

  validation {
    condition     = contains([256, 512, 1024, 2048, 4096], var.ingest_cpu)
    error_message = "ingest_cpu must be a valid Fargate value: 256, 512, 1024, 2048 or 4096."
  }
}

variable "ingest_memory" {
  type        = number
  description = "Fargate memory (MiB) for ingest; must be a valid combination with ingest_cpu."
  default     = 512
}

variable "probe_cpu" {
  type        = number
  description = "Fargate CPU units for probe."
  default     = 256

  validation {
    condition     = contains([256, 512, 1024, 2048, 4096], var.probe_cpu)
    error_message = "probe_cpu must be a valid Fargate value: 256, 512, 1024, 2048 or 4096."
  }
}

variable "probe_memory" {
  type        = number
  description = "Fargate memory (MiB) for probe; must be a valid combination with probe_cpu."
  default     = 512
}

variable "probe_config_json" {
  type        = string
  description = "JSON probe configuration, passed to the probe task as the PROBE_CONFIG_JSON env var."

  validation {
    condition     = can(jsondecode(var.probe_config_json))
    error_message = "probe_config_json must be valid JSON."
  }
}

variable "ingest_default_service_id" {
  type        = number
  description = "Value for INGEST_DEFAULT_SERVICE_ID. Omitted from the task when null."
  default     = null
}

variable "probe_log_format" {
  type        = string
  description = "Value for PROBE_LOG_FORMAT: text or json."
  default     = "text"
  nullable    = false

  validation {
    condition     = contains(["text", "json"], var.probe_log_format)
    error_message = "probe_log_format must be one of: text, json."
  }
}

variable "ingest_log_level" {
  type        = string
  description = "Value for INGEST_LOG_LEVEL: one of debug, info, warning, error."
  default     = "info"
  nullable    = false

  validation {
    condition     = contains(["debug", "info", "warning", "error"], var.ingest_log_level)
    error_message = "ingest_log_level must be one of: debug, info, warning, error."
  }
}

variable "ingest_health_check_path" {
  type        = string
  description = "ALB health check path for ingest. Not part of the shared contract; confirm what the ingest service serves."
  default     = "/healthz"
}

variable "web_health_check_path" {
  type        = string
  description = "ALB health check path for web."
  default     = "/"
}

variable "service_discovery_namespace" {
  type        = string
  description = "Cloud Map private DNS namespace. Defaults to \"<name>.local\"."
  default     = null
}

variable "log_retention_days" {
  type        = number
  description = "CloudWatch log retention in days."
  default     = 30

  validation {
    condition     = contains([1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653], var.log_retention_days)
    error_message = "log_retention_days must be a value CloudWatch Logs accepts (e.g. 7, 14, 30, 90, 365)."
  }
}

variable "log_kms_key_id" {
  type        = string
  description = "KMS key ARN for encrypting CloudWatch log groups. When null, the default encryption is used."
  default     = null

  validation {
    condition     = var.log_kms_key_id == null || can(regex("^arn:aws[a-z-]*:kms:", var.log_kms_key_id))
    error_message = "log_kms_key_id must be a KMS key ARN (e.g., arn:aws:kms:region:account:key/id)."
  }
}

variable "tags" {
  type        = map(string)
  description = "Tags applied to all resources."
  default     = {}
}

variable "alb_deletion_protection" {
  type        = bool
  description = "Enable deletion protection on the load balancer. When true, terraform destroy and ALB replacement will fail until this is set to false and applied."
  default     = true
  nullable    = false
}

variable "alb_idle_timeout" {
  type        = number
  description = "ALB idle timeout in seconds (1-4000). Raise it for long-running requests such as large CSV exports."
  default     = 60
  nullable    = false

  validation {
    condition     = var.alb_idle_timeout >= 1 && var.alb_idle_timeout <= 4000 && floor(var.alb_idle_timeout) == var.alb_idle_timeout
    error_message = "alb_idle_timeout must be a whole number of seconds between 1 and 4000."
  }
}

variable "alb_drop_invalid_header_fields" {
  type        = bool
  description = "Drop HTTP header fields with invalid names or values at the ALB instead of forwarding them."
  default     = true
  nullable    = false
}

variable "enable_alarms" {
  type        = bool
  description = "Create the CloudWatch alarms. Set to false to create none."
  default     = true
}

variable "enable_container_insights" {
  type        = bool
  description = "Turn on ECS Container Insights for the cluster. It adds CloudWatch cost; set to false to save it. When false, the <name>-running-tasks-* alarms are not created (they read the ECS/ContainerInsights metrics), so api, web, ingest and probe have no running-below-desired alarm."
  default     = true
}

variable "efs_enable_backup" {
  type        = bool
  description = "Turn on EFS automatic backups (AWS Backup) for the SQLite file system. Adds backup storage cost. Set to false to skip."
  default     = true
}

variable "enable_execute_command" {
  type        = bool
  description = "Enable ECS Exec (shell access) on all services. Grants the task roles ssmmessages permissions. Operators also need ecs:ExecuteCommand. Leave false unless debugging."
  default     = false
  nullable    = false
}

variable "alarm_sns_topic_arn" {
  type        = string
  description = "SNS topic notified when an alarm changes state (ALARM and OK). When null the alarms exist but notify nobody."
  default     = null

  validation {
    condition     = var.alarm_sns_topic_arn == null || can(regex("^arn:aws[a-z-]*:sns:", var.alarm_sns_topic_arn))
    error_message = "alarm_sns_topic_arn must be an SNS topic ARN."
  }
}

variable "alb_access_logs_bucket" {
  type        = string
  description = "Name of an existing S3 bucket that receives ALB access logs. When null access logs are off. The module does not create the bucket or its policy."
  default     = null

  validation {
    condition     = var.alb_access_logs_bucket == null || can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.alb_access_logs_bucket))
    error_message = "alb_access_logs_bucket must be an S3 bucket name, not an ARN."
  }
}

variable "alb_access_logs_prefix" {
  type        = string
  description = "Key prefix for ALB access logs. Only used when alb_access_logs_bucket is set."
  default     = null
}

variable "alarm_5xx_threshold" {
  type        = number
  description = "Number of 5xx responses in 5 minutes, from targets and from the ALB itself, that triggers the 5xx alarms."
  default     = 5
}

variable "alarm_web_response_time_seconds" {
  type        = number
  description = "p95 TargetResponseTime in seconds that triggers the web response time alarm."
  default     = 2

  validation {
    condition     = var.alarm_web_response_time_seconds > 0
    error_message = "alarm_web_response_time_seconds must be greater than 0."
  }
}

variable "alarm_api_cpu_percent" {
  type        = number
  description = "Average api CPU utilization percent (of the task's reserved CPU) that triggers the api CPU alarm."
  default     = 80

  validation {
    condition     = var.alarm_api_cpu_percent > 0 && var.alarm_api_cpu_percent <= 100
    error_message = "alarm_api_cpu_percent must be greater than 0 and at most 100."
  }
}

variable "alarm_api_memory_percent" {
  type        = number
  description = "Average api memory utilization percent (of the task's reserved memory) that triggers the api memory alarm."
  default     = 80

  validation {
    condition     = var.alarm_api_memory_percent > 0 && var.alarm_api_memory_percent <= 100
    error_message = "alarm_api_memory_percent must be greater than 0 and at most 100."
  }
}

variable "secret_key_secret_arn" {
  type        = string
  description = "ARN of a Secrets Manager secret containing the TIDEPOOL_SECRET_KEY (32 bytes as hex or base64). When null, the env var is omitted and webhook/Slack channel creation returns 503. See README for setup and rotation."
  default     = null

  validation {
    condition     = var.secret_key_secret_arn == null || can(regex("^arn:aws[a-z-]*:secretsmanager:", var.secret_key_secret_arn))
    error_message = "secret_key_secret_arn must be a Secrets Manager ARN or null."
  }
}

variable "pagerduty_webhook_secret_arn" {
  type        = string
  description = "ARN of a Secrets Manager secret containing the PagerDuty Webhooks V3 signing secret (PAGERDUTY_WEBHOOK_SECRET). When null, the env var is omitted from the ingest task and POST /webhooks/pagerduty returns 503."
  default     = null

  validation {
    condition     = var.pagerduty_webhook_secret_arn == null || can(regex("^arn:aws[a-z-]*:secretsmanager:", var.pagerduty_webhook_secret_arn))
    error_message = "pagerduty_webhook_secret_arn must be a Secrets Manager ARN or null."
  }
}

variable "pagerduty_api_token_secret_arn" {
  type        = string
  description = "ARN of a Secrets Manager secret containing the PagerDuty REST API token (PAGERDUTY_API_TOKEN). When null, the env var is omitted from the ingest task and the PagerDuty service sync is disabled."
  default     = null

  validation {
    condition     = var.pagerduty_api_token_secret_arn == null || can(regex("^arn:aws[a-z-]*:secretsmanager:", var.pagerduty_api_token_secret_arn))
    error_message = "pagerduty_api_token_secret_arn must be a Secrets Manager ARN or null."
  }
}
