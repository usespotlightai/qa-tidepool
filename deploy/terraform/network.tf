resource "aws_security_group" "alb" {
  name_prefix = "${var.name}-alb-"
  description = "ALB"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-alb" })

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "alb_http" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTP"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  count = local.https ? 1 : 0

  security_group_id = aws_security_group.alb.id
  description       = "HTTPS"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "alb_all" {
  security_group_id = aws_security_group.alb.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_security_group" "api" {
  name_prefix = "${var.name}-api-"
  description = "api task"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-api" })

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group" "web" {
  name_prefix = "${var.name}-web-"
  description = "web task"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-web" })

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group" "ingest" {
  name_prefix = "${var.name}-ingest-"
  description = "ingest task"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-ingest" })

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group" "probe" {
  name_prefix = "${var.name}-probe-"
  description = "probe task (no ingress)"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-probe" })

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group" "efs" {
  name_prefix = "${var.name}-efs-"
  description = "EFS mount targets"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-efs" })

  lifecycle {
    create_before_destroy = true
  }
}

# Task egress is open.
resource "aws_vpc_security_group_egress_rule" "tasks_all" {
  for_each = {
    api    = aws_security_group.api.id
    web    = aws_security_group.web.id
    ingest = aws_security_group.ingest.id
    probe  = aws_security_group.probe.id
  }

  security_group_id = each.value
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

# ALB -> web and ingest only. The ALB never reaches api: /api/* is proxied by
# the web nginx.
resource "aws_vpc_security_group_ingress_rule" "web_from_alb" {
  security_group_id            = aws_security_group.web.id
  description                  = "ALB to web"
  ip_protocol                  = "tcp"
  from_port                    = local.web_port
  to_port                      = local.web_port
  referenced_security_group_id = aws_security_group.alb.id
}

resource "aws_vpc_security_group_ingress_rule" "ingest_from_alb" {
  security_group_id            = aws_security_group.ingest.id
  description                  = "ALB to ingest"
  ip_protocol                  = "tcp"
  from_port                    = local.ingest_port
  to_port                      = local.ingest_port
  referenced_security_group_id = aws_security_group.alb.id
}

# api is reached by web (nginx proxy), ingest and probe.
resource "aws_vpc_security_group_ingress_rule" "api_from_clients" {
  for_each = {
    web    = aws_security_group.web.id
    ingest = aws_security_group.ingest.id
    probe  = aws_security_group.probe.id
  }

  security_group_id            = aws_security_group.api.id
  description                  = "${each.key} to api"
  ip_protocol                  = "tcp"
  from_port                    = local.api_port
  to_port                      = local.api_port
  referenced_security_group_id = each.value
}

resource "aws_vpc_security_group_ingress_rule" "efs_from_tasks" {
  for_each = {
    api    = aws_security_group.api.id
    ingest = aws_security_group.ingest.id
  }

  security_group_id            = aws_security_group.efs.id
  description                  = "NFS from ${each.key}"
  ip_protocol                  = "tcp"
  from_port                    = 2049
  to_port                      = 2049
  referenced_security_group_id = each.value
}
