import type { Db } from './db.js';
import type { BudgetAlert } from './budget-alerts.js';
import type { IncidentStatus, Severity } from './domain/types.js';
import type { EVENT_TYPES } from './webhook-subscriptions.js';

export type WebhookEventType = (typeof EVENT_TYPES)[number] | 'webhook.ping';

export type EventRow = {
  id: number;
  type: WebhookEventType;
  service_id: number | null;
  /** JSON text of the envelope's `data` only. */
  payload: string;
  created_at: string;
};

export type DeliveryRow = {
  id: number;
  event_id: number;
  subscription_id: number;
  status: 'pending' | 'succeeded' | 'failed';
  attempt_count: number;
  next_attempt_at: string | null;
  created_at: string;
  updated_at: string;
};

export type IncidentInput = {
  id: number;
  service_id: number;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  responder: string | null;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
};

export type MaintenanceInput = {
  id: number;
  service_id: number;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
};

export type IncidentEventData = {
  incident: IncidentInput;
  escalation?: { from_name: string; to_name: string };
};
export type BudgetAlertEventData = {
  service_id: number;
  alert: Pick<BudgetAlert, 'id' | 'triggered_at' | 'burn_rate_1h' | 'threshold'>;
};
export type MaintenanceEventData = { maintenance: MaintenanceInput };
export type PingEventData = { message: 'Tidepool test ping'; subscription_id: number };

export type EventData = IncidentEventData | BudgetAlertEventData | MaintenanceEventData | PingEventData;

// Each builder picks exactly the contract fields so extra row columns (owner_email, ...) never leak.
export function incidentEventData(
  i: IncidentInput,
  escalation?: { from_name: string; to_name: string },
): IncidentEventData {
  const data: IncidentEventData = {
    incident: {
      id: i.id,
      service_id: i.service_id,
      title: i.title,
      severity: i.severity,
      status: i.status,
      responder: i.responder,
      created_at: i.created_at,
      acknowledged_at: i.acknowledged_at,
      resolved_at: i.resolved_at,
    },
  };
  if (escalation) data.escalation = { from_name: escalation.from_name, to_name: escalation.to_name };
  return data;
}

export function budgetAlertEventData(a: BudgetAlert): BudgetAlertEventData {
  return {
    service_id: a.service_id,
    alert: {
      id: a.id,
      triggered_at: a.triggered_at,
      burn_rate_1h: a.burn_rate_1h,
      threshold: a.threshold,
    },
  };
}

export function maintenanceEventData(m: MaintenanceInput): MaintenanceEventData {
  return {
    maintenance: {
      id: m.id,
      service_id: m.service_id,
      title: m.title,
      description: m.description,
      starts_at: m.starts_at,
      ends_at: m.ends_at,
    },
  };
}

export function pingEventData(subscriptionId: number): PingEventData {
  return { message: 'Tidepool test ping', subscription_id: subscriptionId };
}

export type RecordEventInput = {
  type: WebhookEventType;
  service_id: number | null;
  data: EventData;
};

const MATCHING_SUBSCRIPTIONS = `
  SELECT id FROM webhook_subscriptions
  WHERE paused = 0
    AND (service_id IS NULL OR service_id = ?)
    AND EXISTS (SELECT 1 FROM json_each(event_types) WHERE value = ?)
  ORDER BY id`;

// Records the event and one pending delivery per matching subscription, atomically.
// webhook.ping is never matched here: the ping task creates its own delivery.
export function recordEvent(
  db: Db,
  input: RecordEventInput,
  now: Date,
): { event: EventRow; deliveries: DeliveryRow[] } {
  const at = now.toISOString();
  return db.transaction(() => {
    const eventId = Number(
      db
        .prepare('INSERT INTO webhook_events (type, service_id, payload, created_at) VALUES (?, ?, ?, ?)')
        .run(input.type, input.service_id, JSON.stringify(input.data), at).lastInsertRowid,
    );
    // A null event service_id binds as NULL, so `service_id = ?` is false and only unfiltered subscriptions match.
    const subs =
      input.type === 'webhook.ping'
        ? []
        : (db.prepare(MATCHING_SUBSCRIPTIONS).all(input.service_id, input.type) as { id: number }[]);
    const insert = db.prepare(
      `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, 'pending', 0, ?, ?, ?)`,
    );
    const get = db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?');
    const deliveries = subs.map(
      (s) => get.get(Number(insert.run(eventId, s.id, at, at, at).lastInsertRowid)) as DeliveryRow,
    );
    const event = db.prepare('SELECT * FROM webhook_events WHERE id = ?').get(eventId) as EventRow;
    return { event, deliveries };
  })();
}

// The one serialisation of the delivered body; the worker signs exactly these bytes.
export function eventBody(event: EventRow): string {
  return JSON.stringify({
    id: event.id,
    type: event.type,
    created_at: event.created_at,
    data: JSON.parse(event.payload) as unknown,
  });
}
