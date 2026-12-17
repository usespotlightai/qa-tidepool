locals {
  alarm_actions = var.alarm_sns_topic_arn == null ? [] : [var.alarm_sns_topic_arn]

  alarm_target_groups = var.enable_alarms ? {
    web    = aws_lb_target_group.web.arn_suffix
    ingest = aws_lb_target_group.ingest.arn_suffix
  } : {}

  alarm_services = var.enable_alarms && var.enable_container_insights ? {
    api    = aws_ecs_service.api.name
    web    = aws_ecs_service.web.name
    ingest = aws_ecs_service.ingest.name
    probe  = aws_ecs_service.probe.name
  } : {}
}

# Unhealthy for 5 consecutive minutes. Rides out a rolling replacement of a task.
resource "aws_cloudwatch_metric_alarm" "unhealthy_hosts" {
  for_each = local.alarm_target_groups

  alarm_name          = "${var.name}-unhealthy-hosts-${each.key}"
  alarm_description   = "${each.key} has had an unhealthy target behind the ALB for 5 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "UnHealthyHostCount"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # a group with no targets is caught by the running-tasks alarm
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
    TargetGroup  = each.value
  }
}

# Running below desired for 5 consecutive minutes. api and ingest deploy with
# minimum healthy 0%, so a deploy stops the old task first; 5 minutes rides that out.
# Needs Container Insights; skipped when enable_container_insights is false.
resource "aws_cloudwatch_metric_alarm" "running_tasks" {
  for_each = local.alarm_services

  alarm_name          = "${var.name}-running-tasks-${each.key}"
  alarm_description   = "${each.key} has had fewer running tasks than desired for 5 minutes."
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = 0
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching" # Container Insights going silent for a dead service should alarm
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  metric_query {
    id          = "e1"
    expression  = "m1 - m2"
    label       = "Running minus desired tasks"
    return_data = true
  }

  metric_query {
    id = "m1"
    metric {
      namespace   = "ECS/ContainerInsights"
      metric_name = "RunningTaskCount"
      stat        = "Minimum"
      period      = 60
      dimensions = {
        ClusterName = aws_ecs_cluster.this.name
        ServiceName = each.value
      }
    }
  }

  metric_query {
    id = "m2"
    metric {
      namespace   = "ECS/ContainerInsights"
      metric_name = "DesiredTaskCount"
      stat        = "Maximum"
      period      = 60
      dimensions = {
        ClusterName = aws_ecs_cluster.this.name
        ServiceName = each.value
      }
    }
  }
}

# Absolute count, not a rate: with one task per service traffic is low and a rate would flap.
resource "aws_cloudwatch_metric_alarm" "target_5xx" {
  count = var.enable_alarms ? 1 : 0

  alarm_name          = "${var.name}-target-5xx"
  alarm_description   = "Targets behind the ALB returned at least ${var.alarm_5xx_threshold} 5xx responses in 5 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_Target_5XX_Count"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = var.alarm_5xx_threshold
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # no traffic, no data
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
  }
}

resource "aws_cloudwatch_metric_alarm" "elb_5xx" {
  count = var.enable_alarms ? 1 : 0

  alarm_name          = "${var.name}-elb-5xx"
  alarm_description   = "The ALB itself returned at least ${var.alarm_5xx_threshold} 5xx responses in 5 minutes (e.g. no reachable target)."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_ELB_5XX_Count"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = var.alarm_5xx_threshold
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # ELB 5xx is only published when non-zero
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
  }
}

# Web p95 response time alarm, 5-minute ride-out like other alarms.
resource "aws_cloudwatch_metric_alarm" "web_response_time" {
  count = var.enable_alarms ? 1 : 0

  alarm_name          = "${var.name}-web-response-time"
  alarm_description   = "Web p95 TargetResponseTime has exceeded ${var.alarm_web_response_time_seconds} seconds for 5 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "TargetResponseTime"
  extended_statistic  = "p95"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = var.alarm_web_response_time_seconds
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching" # no traffic gives no data, and the running-tasks alarm catches a dead service
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
    TargetGroup  = aws_lb_target_group.web.arn_suffix
  }
}

# Api CPU pressure, 5-minute ride-out like other alarms. SQLite runs on the single api task, so this is the first sign of trouble.
# Uses the AWS/ECS service metrics, not Container Insights.
resource "aws_cloudwatch_metric_alarm" "api_cpu" {
  count = var.enable_alarms ? 1 : 0

  alarm_name          = "${var.name}-api-cpu"
  alarm_description   = "Api CPUUtilization has averaged at least ${var.alarm_api_cpu_percent} percent for 5 minutes."
  namespace           = "AWS/ECS"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = var.alarm_api_cpu_percent
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # no data while the task is down is not pressure, and the running-tasks alarm catches a dead api
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  dimensions = {
    ClusterName = aws_ecs_cluster.this.name
    ServiceName = aws_ecs_service.api.name
  }
}

# Api memory pressure, 5-minute ride-out like other alarms. SQLite runs on the single api task, so this is the first sign of trouble.
# Uses the AWS/ECS service metrics, not Container Insights.
resource "aws_cloudwatch_metric_alarm" "api_memory" {
  count = var.enable_alarms ? 1 : 0

  alarm_name          = "${var.name}-api-memory"
  alarm_description   = "Api MemoryUtilization has averaged at least ${var.alarm_api_memory_percent} percent for 5 minutes."
  namespace           = "AWS/ECS"
  metric_name         = "MemoryUtilization"
  statistic           = "Average"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = var.alarm_api_memory_percent
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching" # no data while the task is down is not pressure, and the running-tasks alarm catches a dead api
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
  tags                = var.tags

  dimensions = {
    ClusterName = aws_ecs_cluster.this.name
    ServiceName = aws_ecs_service.api.name
  }
}
