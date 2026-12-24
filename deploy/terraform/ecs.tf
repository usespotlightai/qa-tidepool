locals {
  log_options = { for svc, lg in {
    api    = aws_cloudwatch_log_group.api.name
    web    = aws_cloudwatch_log_group.web.name
    ingest = aws_cloudwatch_log_group.ingest.name
    probe  = aws_cloudwatch_log_group.probe.name
    } : svc => {
    logDriver = "awslogs"
    options = {
      "awslogs-group"         = lg
      "awslogs-region"        = data.aws_region.current.name
      "awslogs-stream-prefix" = svc
    }
  } }
}

resource "aws_ecs_cluster" "this" {
  name = var.name
  tags = var.tags

  setting {
    name  = "containerInsights"
    value = var.enable_container_insights ? "enabled" : "disabled"
  }
}

# ---- api ----
resource "aws_ecs_task_definition" "api" {
  family                   = "${var.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.api_cpu
  memory                   = var.api_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.api.arn
  tags                     = var.tags

  volume {
    name = "data"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.this.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.api.id
        iam             = "ENABLED"
      }
    }
  }

  container_definitions = jsonencode([{
    name         = "api"
    image        = var.image_api
    essential    = true
    portMappings = [{ containerPort = local.api_port, protocol = "tcp" }]
    environment = [
      { name = "PORT", value = tostring(local.api_port) },
      { name = "DB_PATH", value = "/data/tidepool.sqlite" },
      { name = "RATE_LIMIT_MAX", value = tostring(var.api_rate_limit_max) },
      { name = "TIDEPOOL_RETENTION_DAYS", value = tostring(var.api_retention_days) },
    ]
    secrets          = var.secret_key_secret_arn == null ? [] : [{ name = "TIDEPOOL_SECRET_KEY", valueFrom = var.secret_key_secret_arn }]
    mountPoints      = [{ sourceVolume = "data", containerPath = "/data" }]
    logConfiguration = local.log_options.api
  }])
}

resource "aws_ecs_service" "api" {
  name                   = "api"
  enable_execute_command = var.enable_execute_command
  cluster                = aws_ecs_cluster.this.id
  task_definition        = aws_ecs_task_definition.api.arn
  launch_type            = "FARGATE"
  tags                   = var.tags

  # SQLite is single-writer: exactly one task, and never two during a deploy
  # (stop the old task before starting the new one). Costs brief downtime.
  desired_count                      = 1
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.api.id]
    assign_public_ip = false
  }

  service_registries {
    registry_arn = aws_service_discovery_service.api.arn
  }

  depends_on = [aws_efs_mount_target.this]
}

# ---- web ----
resource "aws_ecs_task_definition" "web" {
  family                   = "${var.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.web_cpu
  memory                   = var.web_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.web.arn
  tags                     = var.tags

  container_definitions = jsonencode([{
    name         = "web"
    image        = var.image_web
    essential    = true
    portMappings = [{ containerPort = local.web_port, protocol = "tcp" }]
    environment = [
      { name = "API_UPSTREAM", value = local.api_url },
    ]
    logConfiguration = local.log_options.web
  }])
}

resource "aws_ecs_service" "web" {
  name                   = "web"
  enable_execute_command = var.enable_execute_command
  cluster                = aws_ecs_cluster.this.id
  task_definition        = aws_ecs_task_definition.web.arn
  launch_type            = "FARGATE"
  desired_count          = var.web_desired_count
  tags                   = var.tags

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.web.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.web.arn
    container_name   = "web"
    container_port   = local.web_port
  }

  depends_on = [aws_lb_listener.http]
}

# ---- ingest ----
resource "aws_ecs_task_definition" "ingest" {
  family                   = "${var.name}-ingest"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.ingest_cpu
  memory                   = var.ingest_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.ingest.arn
  tags                     = var.tags

  volume {
    name = "data"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.this.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.ingest.id
        iam             = "ENABLED"
      }
    }
  }

  container_definitions = jsonencode([{
    name         = "ingest"
    image        = var.image_ingest
    essential    = true
    portMappings = [{ containerPort = local.ingest_port, protocol = "tcp" }]
    environment = concat(
      [
        { name = "TIDEPOOL_API_URL", value = local.api_url },
        { name = "INGEST_PORT", value = tostring(local.ingest_port) },
        { name = "INGEST_DB_PATH", value = "/data/ingest.sqlite" },
        { name = "INGEST_LOG_LEVEL", value = var.ingest_log_level },
        { name = "INGEST_RETENTION_DAYS", value = tostring(var.ingest_retention_days) },
      ],
      var.ingest_default_service_id == null ? [] : [
        { name = "INGEST_DEFAULT_SERVICE_ID", value = tostring(var.ingest_default_service_id) },
      ],
    )
    secrets = concat(
      var.pagerduty_webhook_secret_arn == null ? [] : [{ name = "PAGERDUTY_WEBHOOK_SECRET", valueFrom = var.pagerduty_webhook_secret_arn }],
      var.pagerduty_api_token_secret_arn == null ? [] : [{ name = "PAGERDUTY_API_TOKEN", valueFrom = var.pagerduty_api_token_secret_arn }],
    )
    mountPoints      = [{ sourceVolume = "data", containerPath = "/data" }]
    logConfiguration = local.log_options.ingest
  }])
}

resource "aws_ecs_service" "ingest" {
  name                   = "ingest"
  enable_execute_command = var.enable_execute_command
  cluster                = aws_ecs_cluster.this.id
  task_definition        = aws_ecs_task_definition.ingest.arn
  launch_type            = "FARGATE"
  tags                   = var.tags

  # SQLite is single-writer: see the api service.
  desired_count                      = 1
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.ingest.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.ingest.arn
    container_name   = "ingest"
    container_port   = local.ingest_port
  }

  depends_on = [aws_efs_mount_target.this, aws_lb_listener.http]
}

# ---- probe ----
# No port. The config JSON is passed as PROBE_CONFIG_JSON and the probe reads
# it directly; no entrypoint writer is needed. PROBE_CONFIG below is only a
# fallback: PROBE_CONFIG_JSON wins when it is non-blank.
resource "aws_ecs_task_definition" "probe" {
  family                   = "${var.name}-probe"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.probe_cpu
  memory                   = var.probe_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.probe.arn
  tags                     = var.tags

  container_definitions = jsonencode([{
    name      = "probe"
    image     = var.image_probe
    essential = true
    environment = [
      { name = "TIDEPOOL_API_URL", value = local.api_url },
      { name = "PROBE_CONFIG", value = "/etc/probe/config.json" },
      { name = "PROBE_CONFIG_JSON", value = var.probe_config_json },
      { name = "PROBE_LOG_FORMAT", value = var.probe_log_format },
    ]
    logConfiguration = local.log_options.probe
  }])
}

resource "aws_ecs_service" "probe" {
  name                   = "probe"
  enable_execute_command = var.enable_execute_command
  cluster                = aws_ecs_cluster.this.id
  task_definition        = aws_ecs_task_definition.probe.arn
  launch_type            = "FARGATE"
  desired_count          = 1
  tags                   = var.tags

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.probe.id]
    assign_public_ip = false
  }
}
