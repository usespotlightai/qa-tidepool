# Grafana of production. A firing alert opens a task on the delivery line, and agents read metrics, logs and alerts
# through a Spotlight host, because Grafana answers only on the network of production.
resource "spotlight_secret" "grafana_webhook_secret" {
  workspace_id     = spotlight_workspace.tidepool-labs.id
  name             = "GRAFANA_WEBHOOK_SECRET"
  value_wo         = var.grafana_webhook_secret
  value_wo_version = 1
}

locals {
  # One incident: the alert and the time it began. A later incident of the same alert gets its own task.
  grafana_incident = "$${{ item.fingerprint + \"@\" + item.startsAt }}"

  grafana_get = {
    alerts  = "/api/alertmanager/grafana/api/v2/alerts"
    metrics = "/api/datasources/proxy/uid/prometheus/api/v1/query_range"
    logs    = "/api/datasources/proxy/uid/loki/loki/api/v1/query_range"
  }

  grafana_range_inputs = {
    query = { type = "string", required = true }
    start = { type = "string", required = true, description = "RFC 3339, as in 2026-12-22T22:00:00Z" }
    end   = { type = "string", required = true, description = "RFC 3339" }
  }
}

resource "spotlight_integration" "grafana" {
  team_id = spotlight_team.core.id
  definition = {
    integration = "grafana"
    name        = "Grafana"

    webhook = {
      verify = {
        hmac = {
          algorithm = "sha256"
          secret    = "secret.${spotlight_secret.grafana_webhook_secret.name}"
          signed    = "$${{ headers[\"x-grafana-alerting-timestamp\"] + \":\" + raw }}"
          header    = "x-grafana-alerting-signature"
          freshness = { at = "$${{ headers[\"x-grafana-alerting-timestamp\"] }}", within = "300s" }
        }
      }
      events = [
        {
          forEach = "$${{ body.alerts }}"
          when    = "$${{ item.status == \"firing\" }}"
          raise = {
            happening = "grafana.alert.firing"
            label     = "Alert firing"
            summary   = "A Grafana alert fired."
            marks     = [{ kind = "grafana.alert", value = local.grafana_incident }]
            opens = {
              lineRole    = "delivery"
              title       = "$${{ item.labels.alertname + (has(item.labels.service) ? \": \" + item.labels.service : \"\") }}"
              description = "$${{ item.annotations.summary + \"\\n\\nFiring in production since \" + item.startsAt + \". Find the cause with the grafana tools before you change code.\" }}"
            }
          }
        },
        {
          forEach = "$${{ body.alerts }}"
          when    = "$${{ item.status == \"resolved\" }}"
          raise = {
            happening = "grafana.alert.resolved"
            label     = "Alert resolved"
            summary   = "The Grafana alert stopped firing."
            message   = "$${{ \"The alert stopped firing at \" + item.endsAt + \".\" }}"
            answers   = true # so a run that waits on a person hears it and goes on
            marks     = [{ kind = "grafana.alert", value = local.grafana_incident }]
          }
        },
      ]
    }

    actions = merge(
      {
        list-alerts = {
          from    = "network"
          runners = [local.production_network]
          request = {
            method = "GET"
            url    = "${local.grafana_url}${local.grafana_get.alerts}"
          }
        }
      },
      {
        for name in ["metrics", "logs"] : "query-${name}" => {
          from    = "network"
          runners = [local.production_network]
          request = {
            method = "GET"
            url    = "${local.grafana_url}${local.grafana_get[name]}"
            query = merge(
              { query = "$${{ inputs.query }}", start = "$${{ inputs.start }}", end = "$${{ inputs.end }}" },
              name == "metrics" ? { step = "15s" } : { limit = "200" },
            )
          }
        }
      },
    )

    tools = {
      list-alerts = {
        action        = "list-alerts"
        description   = "List the alerts firing in production now."
        output        = "$${{ response }}"
        readOnly      = true
        enabledOnMark = "grafana.alert"
      }
      query-metrics = {
        action        = "query-metrics"
        description   = "Run a PromQL range query on production, as in probe_success{service=\"api\"}."
        inputs        = local.grafana_range_inputs
        output        = "$${{ response }}"
        readOnly      = true
        enabledOnMark = "grafana.alert"
      }
      query-logs = {
        action        = "query-logs"
        description   = "Run a LogQL range query on production, as in {service=\"api\"} |= \"error\"."
        inputs        = local.grafana_range_inputs
        output        = "$${{ response }}"
        readOnly      = true
        enabledOnMark = "grafana.alert"
      }
    }
  }
}
