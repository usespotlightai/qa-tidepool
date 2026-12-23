# Tidepool's own incidents, for the agents that handle them. A person approves each resolve.
# The API has no login, so a run that reaches it directly could skip that approval. The incident line therefore runs
# on hosts outside the network of production, and only these calls go through a host inside it.
locals {
  tidepool_incident_inputs = {
    incident = { type = "integer", required = true, description = "The incident's id, as in 7." }
    note     = { type = "string", required = true, description = "What was found or done, for the incident's timeline. At most 1000 characters." }
  }
}

resource "spotlight_integration" "tidepool" {
  team_id = spotlight_team.core.id
  definition = {
    integration = "tidepool"
    name        = "Tidepool"

    actions = merge(
      {
        list-incidents = {
          from    = "network"
          runners = [local.production_network]
          request = {
            method = "GET"
            url    = "${local.tidepool_url}/incidents"
          }
        }
      },
      {
        for verb in ["acknowledge", "resolve"] : "${verb}-incident" => {
          from    = "network"
          runners = [local.production_network]
          request = {
            method = "POST"
            url    = "${local.tidepool_url}/incidents/$${{ string(inputs.incident) }}/${verb}"
            body   = "$${{ {\"note\": inputs.note} }}"
          }
        }
      },
    )

    tools = {
      list-incidents = {
        action      = "list-incidents"
        description = "List Tidepool's incidents with their status, severity and service."
        output      = "$${{ response }}"
        readOnly    = true
      }
      acknowledge-incident = {
        action      = "acknowledge-incident"
        description = "Acknowledge an incident, so people know that it is being worked on."
        inputs      = local.tidepool_incident_inputs
        output      = "$${{ {\"status\": response.status} }}"
      }
      resolve-incident = {
        action      = "resolve-incident"
        description = "Propose to resolve an incident. Use it once production shows that the incident is over."
        inputs      = local.tidepool_incident_inputs
        output      = "$${{ {\"status\": response.status} }}"
        approval    = { because = "It closes the incident for everyone on call." }
      }
    }
  }
}
