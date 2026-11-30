data "aws_region" "current" {}

locals {
  https     = var.certificate_arn != null
  namespace = coalesce(var.service_discovery_namespace, "${var.name}.local")
  api_url   = "http://api.${local.namespace}:3000"

  # Same values the app expects: api PORT, ingest INGEST_PORT, web nginx on 80.
  api_port    = 3000
  web_port    = 80
  ingest_port = 8080
}
