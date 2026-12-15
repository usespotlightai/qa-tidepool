# SQLite needs a persistent volume. api and ingest each get an access point
# (own directory, fixed posix user) on one encrypted file system.
# Automatic backups (aws_efs_backup_policy) are on unless efs_enable_backup is false.
resource "aws_efs_file_system" "this" {
  encrypted = true
  tags      = merge(var.tags, { Name = var.name })
}

resource "aws_efs_backup_policy" "this" {
  count          = var.efs_enable_backup ? 1 : 0
  file_system_id = aws_efs_file_system.this.id

  backup_policy {
    status = "ENABLED"
  }
}

resource "aws_efs_mount_target" "this" {
  for_each = toset(var.private_subnet_ids)

  file_system_id  = aws_efs_file_system.this.id
  subnet_id       = each.value
  security_groups = [aws_security_group.efs.id]
}

resource "aws_efs_access_point" "api" {
  file_system_id = aws_efs_file_system.this.id
  tags           = merge(var.tags, { Name = "${var.name}-api" })

  posix_user {
    uid = 1000
    gid = 1000
  }

  root_directory {
    path = "/api"
    creation_info {
      owner_uid   = 1000
      owner_gid   = 1000
      permissions = "0750"
    }
  }
}

resource "aws_efs_access_point" "ingest" {
  file_system_id = aws_efs_file_system.this.id
  tags           = merge(var.tags, { Name = "${var.name}-ingest" })

  posix_user {
    uid = 1001
    gid = 1001
  }

  root_directory {
    path = "/ingest"
    creation_info {
      owner_uid   = 1001
      owner_gid   = 1001
      permissions = "0750"
    }
  }
}
