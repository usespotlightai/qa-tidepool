output "alb_dns_name" {
  value = module.tidepool.alb_dns_name
}

output "alb_zone_id" {
  value = module.tidepool.alb_zone_id
}

output "service_names" {
  value = module.tidepool.service_names
}

output "alarm_names" {
  value = module.tidepool.alarm_names
}

output "target_group_arns" {
  value = module.tidepool.target_group_arns
}

output "target_group_arn_suffixes" {
  value = module.tidepool.target_group_arn_suffixes
}
