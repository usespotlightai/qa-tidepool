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

  # Secret key for webhook and Slack channel creation.
  secret_key_secret_arn = var.secret_key_secret_arn

  tags = { project = "tidepool" }
}
