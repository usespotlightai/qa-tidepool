import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import {
  budgetAlertEventData,
  eventBody,
  incidentEventData,
  maintenanceEventData,
  pingEventData,
  recordEvent,
  type DeliveryRow,
} from '../src/webhook-events.js';

const now = new Date('2026-06-01T12:00:00.000Z');
let db: Db;
let svc: number;
let svc2: number;

const sub = (eventTypes: string[], serviceId: number | null = null, paused = 0): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', ?, ?, ?, ?, ?)`,
      )
      .run(JSON.stringify(eventTypes), serviceId, paused, now.toISOString(), now.toISOString())
      .lastInsertRowid,
  );
const count = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const data = incidentEventData({
  id: 1, service_id: 1, title: 't', severity: 'SEV1', status: 'triggered', responder: null,
  created_at: now.toISOString(), acknowledged_at: null, resolved_at: null,
});

beforeEach(() => {
  db = openDb(':memory:');
  const ins = db.prepare("INSERT INTO services (name, owner_team) VALUES (?, 'ops')");
  svc = Number(ins.run('api').lastInsertRowid);
  svc2 = Number(ins.run('web').lastInsertRowid);
});

describe('recordEvent matching', () => {
  it('matches by type, service filter and paused', () => {
    const match = sub(['incident.created']);
    const equal = sub(['incident.created', 'budget.alert'], svc);
    sub(['incident.created'], svc2);
    sub(['budget.alert']);
    sub(['incident.created'], null, 1);
    const { event, deliveries } = recordEvent(db, { type: 'incident.created', service_id: svc, data }, now);
    expect(deliveries.map((d) => d.subscription_id)).toEqual([match, equal]);
    for (const d of deliveries) {
      expect(d).toMatchObject({
        event_id: event.id, status: 'pending', attempt_count: 0,
        next_attempt_at: now.toISOString(), created_at: now.toISOString(), updated_at: now.toISOString(),
      });
    }
    expect(event).toMatchObject({ type: 'incident.created', service_id: svc, created_at: now.toISOString() });
    expect(JSON.parse(event.payload)).toEqual(data);
  });

  it('an event without a service matches only unfiltered subscriptions', () => {
    const all = sub(['budget.alert']);
    sub(['budget.alert'], svc);
    const { deliveries } = recordEvent(db, { type: 'budget.alert', service_id: null, data }, now);
    expect(deliveries.map((d) => d.subscription_id)).toEqual([all]);
  });

  it('never matches webhook.ping', () => {
    sub(['incident.created', 'incident.acknowledged', 'incident.resolved', 'incident.escalated', 'budget.alert', 'maintenance.started']);
    sub(['webhook.ping']);
    const { event, deliveries } = recordEvent(
      db, { type: 'webhook.ping', service_id: null, data: pingEventData(1) }, now,
    );
    expect(deliveries).toEqual([]);
    expect(count('webhook_events')).toBe(1);
    expect(event.type).toBe('webhook.ping');
  });

  it('records the event when nobody subscribes', () => {
    const { event, deliveries } = recordEvent(db, { type: 'incident.created', service_id: svc, data }, now);
    expect(deliveries).toEqual([]);
    expect(count('webhook_events')).toBe(1);
    expect(event.id).toBe(1);
  });

  it('is atomic: a failing delivery insert leaves no event or deliveries', () => {
    sub(['incident.created']);
    sub(['incident.created']);
    db.exec(`CREATE TRIGGER boom BEFORE INSERT ON webhook_deliveries WHEN NEW.subscription_id = 2
             BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    expect(() => recordEvent(db, { type: 'incident.created', service_id: svc, data }, now)).toThrow('boom');
    expect(count('webhook_events')).toBe(0);
    expect(count('webhook_deliveries')).toBe(0);
  });
});

describe('payload shapes', () => {
  it('incident data has exactly the contract keys and no extras', () => {
    const d = incidentEventData({
      id: 1, service_id: 2, title: 't', severity: 'SEV2', status: 'resolved', responder: 'a',
      created_at: 'c', acknowledged_at: 'k', resolved_at: 'r', owner_email: 'x@y.z',
    } as Parameters<typeof incidentEventData>[0]);
    expect(Object.keys(d)).toEqual(['incident']);
    expect(Object.keys(d.incident)).toEqual([
      'id', 'service_id', 'title', 'severity', 'status', 'responder', 'created_at', 'acknowledged_at', 'resolved_at',
    ]);
  });

  it('escalated adds escalation', () => {
    const d = incidentEventData(data.incident, { from_name: 'a', to_name: 'b', to_email: 'e' } as { from_name: string; to_name: string });
    expect(d.escalation).toEqual({ from_name: 'a', to_name: 'b' });
  });

  it('budget alert, maintenance and ping', () => {
    const b = budgetAlertEventData({
      id: 3, service_id: 4, triggered_at: 't', resolved_at: null, burn_rate_1h: 20, threshold: 14.4,
    });
    expect(b).toEqual({ service_id: 4, alert: { id: 3, triggered_at: 't', burn_rate_1h: 20, threshold: 14.4 } });
    const m = maintenanceEventData({
      id: 1, service_id: 2, title: 't', description: 'd', starts_at: 's', ends_at: 'e',
    });
    expect(m).toEqual({ maintenance: { id: 1, service_id: 2, title: 't', description: 'd', starts_at: 's', ends_at: 'e' } });
    expect(pingEventData(9)).toEqual({ message: 'Tidepool test ping', subscription_id: 9 });
  });

  it('eventBody has the envelope key order and round-trips data', () => {
    const { event } = recordEvent(db, { type: 'incident.created', service_id: svc, data }, now);
    const body = eventBody(event);
    expect(Object.keys(JSON.parse(body))).toEqual(['id', 'type', 'created_at', 'data']);
    expect(JSON.parse(body)).toEqual({ id: event.id, type: 'incident.created', created_at: now.toISOString(), data });
  });
});

describe('schema', () => {
  it('has the delivery indexes', () => {
    const idx = (db.pragma('index_list(webhook_deliveries)') as { name: string }[]).map((i) => i.name);
    expect(idx).toContain('idx_webhook_deliveries_due');
    expect(idx).toContain('idx_webhook_deliveries_sub');
  });

  it('cascades from subscriptions and events to deliveries and attempts', () => {
    const s = sub(['incident.created']);
    const { event, deliveries } = recordEvent(db, { type: 'incident.created', service_id: svc, data }, now);
    const del = deliveries[0] as DeliveryRow;
    db.prepare(
      'INSERT INTO webhook_attempts (delivery_id, attempt, started_at, duration_ms, succeeded) VALUES (?, 1, ?, 5, 1)',
    ).run(del.id, now.toISOString());
    db.prepare('DELETE FROM webhook_subscriptions WHERE id = ?').run(s);
    expect(count('webhook_deliveries')).toBe(0);
    expect(count('webhook_attempts')).toBe(0);
    expect(count('webhook_events')).toBe(1);
    sub(['incident.created']);
    recordEvent(db, { type: 'incident.created', service_id: svc, data }, now);
    db.prepare('DELETE FROM webhook_events').run();
    expect(count('webhook_deliveries')).toBe(0);
    expect(event.id).toBe(1);
  });

  it('keeps events when their service is deleted', () => {
    recordEvent(db, { type: 'incident.created', service_id: svc2, data }, now);
    db.prepare('DELETE FROM services WHERE id = ?').run(svc2);
    expect(db.prepare('SELECT service_id FROM webhook_events').get()).toEqual({ service_id: null });
  });
});
