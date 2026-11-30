resource "aws_service_discovery_private_dns_namespace" "this" {
  name        = local.namespace
  description = "${var.name} service discovery"
  vpc         = var.vpc_id
  tags        = var.tags
}

# Only api needs a DNS name: web, ingest and probe call it as api.<namespace>.
resource "aws_service_discovery_service" "api" {
  name = "api"
  tags = var.tags

  dns_config {
    namespace_id   = aws_service_discovery_private_dns_namespace.this.id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }
  }

  health_check_custom_config {
    failure_threshold = 1
  }
}
