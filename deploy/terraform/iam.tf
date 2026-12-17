data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Execution role: pulls images from ECR, writes to this module's log groups, and reads Secrets Manager secrets.
resource "aws_iam_role" "execution" {
  name_prefix        = "${var.name}-exec-"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "execution" {
  statement {
    sid       = "EcrAuth"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid = "EcrPull"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "Logs"
    actions = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = [
      "${aws_cloudwatch_log_group.api.arn}:*",
      "${aws_cloudwatch_log_group.web.arn}:*",
      "${aws_cloudwatch_log_group.ingest.arn}:*",
      "${aws_cloudwatch_log_group.probe.arn}:*",
    ]
  }

  dynamic "statement" {
    for_each = var.secret_key_secret_arn == null ? [] : [1]
    content {
      sid       = "SecretKeyRead"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [var.secret_key_secret_arn]
    }
  }

  dynamic "statement" {
    for_each = var.pagerduty_webhook_secret_arn == null ? [] : [1]
    content {
      sid       = "PagerDutyWebhookSecretRead"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [var.pagerduty_webhook_secret_arn]
    }
  }

  dynamic "statement" {
    for_each = var.pagerduty_api_token_secret_arn == null ? [] : [1]
    content {
      sid       = "PagerDutyApiTokenSecretRead"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [var.pagerduty_api_token_secret_arn]
    }
  }
}

resource "aws_iam_role_policy" "execution" {
  name   = "execution"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution.json
}

# Task roles: api and ingest may mount only their own EFS access point.
# web and probe get a role with no permissions.
resource "aws_iam_role" "api" {
  name_prefix        = "${var.name}-api-"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

resource "aws_iam_role" "ingest" {
  name_prefix        = "${var.name}-ingest-"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

resource "aws_iam_role" "web" {
  name_prefix        = "${var.name}-web-"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

resource "aws_iam_role" "probe" {
  name_prefix        = "${var.name}-probe-"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "api_efs" {
  statement {
    actions   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
    resources = [aws_efs_file_system.this.arn]
    condition {
      test     = "StringEquals"
      variable = "elasticfilesystem:AccessPointArn"
      values   = [aws_efs_access_point.api.arn]
    }
  }
}

data "aws_iam_policy_document" "ingest_efs" {
  statement {
    actions   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
    resources = [aws_efs_file_system.this.arn]
    condition {
      test     = "StringEquals"
      variable = "elasticfilesystem:AccessPointArn"
      values   = [aws_efs_access_point.ingest.arn]
    }
  }
}

resource "aws_iam_role_policy" "api_efs" {
  name   = "efs"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api_efs.json
}

resource "aws_iam_role_policy" "ingest_efs" {
  name   = "efs"
  role   = aws_iam_role.ingest.id
  policy = data.aws_iam_policy_document.ingest_efs.json
}

# ECS Exec uses the task role, so the SSM messages channel permissions go on
# the task roles (not the execution role), and only when the toggle is on.
data "aws_iam_policy_document" "exec" {
  statement {
    actions = [
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "api_exec" {
  count  = var.enable_execute_command ? 1 : 0
  name   = "exec"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.exec.json
}

resource "aws_iam_role_policy" "ingest_exec" {
  count  = var.enable_execute_command ? 1 : 0
  name   = "exec"
  role   = aws_iam_role.ingest.id
  policy = data.aws_iam_policy_document.exec.json
}

resource "aws_iam_role_policy" "web_exec" {
  count  = var.enable_execute_command ? 1 : 0
  name   = "exec"
  role   = aws_iam_role.web.id
  policy = data.aws_iam_policy_document.exec.json
}

resource "aws_iam_role_policy" "probe_exec" {
  count  = var.enable_execute_command ? 1 : 0
  name   = "exec"
  role   = aws_iam_role.probe.id
  policy = data.aws_iam_policy_document.exec.json
}
