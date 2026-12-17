output "alb_dns_name" {
  description = "DNS name of the ALB."
  value       = aws_lb.this.dns_name
}

output "alb_zone_id" {
  description = "Route 53 hosted zone ID of the ALB, for alias records."
  value       = aws_lb.this.zone_id
}

output "cluster_name" {
  description = "ECS cluster name."
  value       = aws_ecs_cluster.this.name
}

output "cluster_arn" {
  description = "ECS cluster ARN."
  value       = aws_ecs_cluster.this.arn
}

output "service_names" {
  description = "ECS service names by service."
  value = {
    api    = aws_ecs_service.api.name
    web    = aws_ecs_service.web.name
    ingest = aws_ecs_service.ingest.name
    probe  = aws_ecs_service.probe.name
  }
}

output "log_group_names" {
  description = "CloudWatch log group names by service."
  value = {
    api    = aws_cloudwatch_log_group.api.name
    web    = aws_cloudwatch_log_group.web.name
    ingest = aws_cloudwatch_log_group.ingest.name
    probe  = aws_cloudwatch_log_group.probe.name
  }
}

output "security_group_ids" {
  description = "Security group IDs by name."
  value = {
    alb    = aws_security_group.alb.id
    api    = aws_security_group.api.id
    web    = aws_security_group.web.id
    ingest = aws_security_group.ingest.id
    probe  = aws_security_group.probe.id
    efs    = aws_security_group.efs.id
  }
}

output "alarm_names" {
  description = "Names of the CloudWatch alarms (empty when enable_alarms is false)."
  value = concat(
    [for a in aws_cloudwatch_metric_alarm.unhealthy_hosts : a.alarm_name],
    [for a in aws_cloudwatch_metric_alarm.running_tasks : a.alarm_name],
    aws_cloudwatch_metric_alarm.target_5xx[*].alarm_name,
    aws_cloudwatch_metric_alarm.elb_5xx[*].alarm_name,
    aws_cloudwatch_metric_alarm.web_response_time[*].alarm_name,
    aws_cloudwatch_metric_alarm.api_cpu[*].alarm_name,
    aws_cloudwatch_metric_alarm.api_memory[*].alarm_name,
  )
}

output "target_group_arns" {
  description = "Target group ARNs by service."
  value = {
    web    = aws_lb_target_group.web.arn
    ingest = aws_lb_target_group.ingest.arn
  }
}

output "target_group_arn_suffixes" {
  description = "Target group ARN suffixes by service, for the TargetGroup dimension of AWS/ApplicationELB CloudWatch metrics."
  value = {
    web    = aws_lb_target_group.web.arn_suffix
    ingest = aws_lb_target_group.ingest.arn_suffix
  }
}
