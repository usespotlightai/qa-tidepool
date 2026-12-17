provider "aws" {
  region = "us-east-1"
}

variable "alarm_sns_topic_arn" {
  type        = string
  description = "SNS topic ARN for alarm notifications (null = notify nobody)."
  default     = null
}

variable "secret_key_secret_arn" {
  type        = string
  description = "Secrets Manager ARN for TIDEPOOL_SECRET_KEY (32 bytes as hex or base64, null = omitted)."
  default     = null
}

variable "pagerduty_webhook_secret_arn" {
  type        = string
  description = "Secrets Manager ARN for PAGERDUTY_WEBHOOK_SECRET (PagerDuty Webhooks V3 signing secret, null = omitted)."
  default     = null
}

variable "pagerduty_api_token_secret_arn" {
  type        = string
  description = "Secrets Manager ARN for PAGERDUTY_API_TOKEN (PagerDuty REST API token, null = omitted and the service sync is off)."
  default     = null
}

variable "log_kms_key_id" {
  type        = string
  description = "KMS key ARN for encrypting CloudWatch log groups (null = use AWS-managed encryption)."
  default     = null
}

module "tidepool" {
  source = "../.."

  name               = "tidepool"
  vpc_id             = "vpc-0123456789abcdef0"
  public_subnet_ids  = ["subnet-0aaaaaaaaaaaaaaa1", "subnet-0aaaaaaaaaaaaaaa2"]
  private_subnet_ids = ["subnet-0bbbbbbbbbbbbbbb1", "subnet-0bbbbbbbbbbbbbbb2"]

  image_api    = "123456789012.dkr.ecr.us-east-1.amazonaws.com/tidepool-api:latest"
  image_web    = "123456789012.dkr.ecr.us-east-1.amazonaws.com/tidepool-web:latest"
  image_ingest = "123456789012.dkr.ecr.us-east-1.amazonaws.com/tidepool-ingest:latest"
  image_probe  = "123456789012.dkr.ecr.us-east-1.amazonaws.com/tidepool-probe:latest"

  probe_config_json = jsonencode({
    probes = []
  })

  # Alarms are on by default. With no topic they exist but notify nobody.
  alarm_sns_topic_arn = var.alarm_sns_topic_arn
  # enable_alarms     = false
  # enable_container_insights = false

  # Secret key for webhook and Slack channel creation.
  secret_key_secret_arn = var.secret_key_secret_arn

  # PagerDuty webhook signing secret for ingest.
  pagerduty_webhook_secret_arn = var.pagerduty_webhook_secret_arn

  # PagerDuty REST API token for the ingest service sync.
  pagerduty_api_token_secret_arn = var.pagerduty_api_token_secret_arn

  # Encrypt CloudWatch log groups with a customer-managed KMS key (key ARN, not key ID).
  # The key policy must allow logs.<region>.amazonaws.com to use kms:Encrypt*, kms:Decrypt*, etc.
  log_kms_key_id = var.log_kms_key_id

  tags = { project = "tidepool" }
}
