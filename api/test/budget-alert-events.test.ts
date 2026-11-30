import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { evaluateBudgetAlerts } from '../src/budget-alerts.js';
import { startBudgetAlertWorker } from '../src/budget-alert-worker.js';
import { openDb, type Db } from '../src/db.js';
import type { EventRow } from '../src/webhook-events.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (offset: number): string => new Date(NOW.getTime() + offset).toISOString();

let db: Db;
let clock: Date;
let app: Hono;

beforeEach(() => {
  clock = NOW;
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
});
afterEach(() => {
  vi.useRealTimers();
});

const service = (name: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'team').lastInsertRowid);
const outage = (serviceId: number, startOffset: number): number =>
  Number(
    db
      .prepare(
        "INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, 't', 'SEV1', 'triggered', ?)",
      )
      .run(serviceId, iso(startOffset)).lastInsertRowid,
  );
const sub = (serviceId: number | null = null, paused = 0): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["budget.alert"]', ?, ?, ?, ?)`,
      )
      .run(serviceId, paused, NOW.toISOString(), NOW.toISOString()).lastInsertRowid,
  );
const events = (): EventRow[] => db.prepare("SELECT * FROM webhook_events WHERE type = 'budget.alert' ORDER BY id").all() as EventRow[];
const deliveries = (subId: number): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE subscription_id = ?').get(subId) as { n: number }).n;
const resolveAll = (): void => {
  db.prepare("UPDATE incidents SET status = 'resolved', resolved_at = ?").run(iso(-20 * MIN));
};

describe('budget.alert events', () => {
  it('records one event with the alert fields and a pending delivery when an alert opens', () => {
    const a = service('a');
    const s = sub(a);
    outage(a, -30 * MIN);
    evaluateBudgetAlerts(db, clock, 14.4);
    const alert = db.prepare('SELECT * FROM budget_alerts').get() as {
      id: number;
      triggered_at: string;
      burn_rate_1h: number;
      threshold: number;
    };
    const rows = events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'budget.alert', service_id: a, created_at: NOW.toISOString() });
    expect(JSON.parse(rows[0]?.payload ?? '')).toEqual({
      service_id: a,
      alert: {
        id: alert.id,
        triggered_at: alert.triggered_at,
        burn_rate_1h: alert.burn_rate_1h,
        threshold: alert.threshold,
      },
    });
    expect(deliveries(s)).toBe(1);
  });

  it('records no further events while the alert stays open', () => {
    const a = service('a');
    outage(a, -30 * MIN);
    for (let i = 0; i < 3; i++) evaluateBudgetAlerts(db, clock, 14.4);
    expect(events()).toHaveLength(1);
  });

  it('emits nothing on resolve, and a second event on re-open', () => {
    const a = service('a');
    outage(a, -30 * MIN);
    evaluateBudgetAlerts(db, clock, 14.4);
    resolveAll();
    clock = new Date(NOW.getTime() + 2 * HOUR);
    expect(evaluateBudgetAlerts(db, clock, 14.4)).toEqual({ opened: 0, resolved: 1 });
    expect(events()).toHaveLength(1);
    outage(a, 2 * HOUR - 10 * MIN);
    expect(evaluateBudgetAlerts(db, clock, 14.4).opened).toBe(1);
    const rows = events();
    expect(rows).toHaveLength(2);
    const ids = rows.map((r) => (JSON.parse(r.payload) as { alert: { id: number } }).alert.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('respects subscriber service filters and pause', () => {
    const a = service('a');
    const b = service('b');
    const forA = sub(a);
    const forB = sub(b);
    const all = sub(null);
    const paused = sub(null, 1);
    outage(a, -30 * MIN);
    evaluateBudgetAlerts(db, clock, 14.4);
    expect([deliveries(forA), deliveries(forB), deliveries(all), deliveries(paused)]).toEqual([1, 0, 1, 0]);
    outage(b, -30 * MIN);
    evaluateBudgetAlerts(db, clock, 14.4);
    expect([deliveries(forA), deliveries(forB), deliveries(all), deliveries(paused)]).toEqual([1, 1, 2, 0]);
  });

  it('records the event even with no subscribers', () => {
    const a = service('a');
    outage(a, -30 * MIN);
    evaluateBudgetAlerts(db, clock, 14.4);
    expect(events()).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries').get()).toEqual({ n: 0 });
  });

  it('emits from the worker', () => {
    vi.useFakeTimers();
    const a = service('a');
    outage(a, -30 * MIN);
    startBudgetAlertWorker(db, { intervalMs: 1000, threshold: 14.4, now: () => clock }).stop();
    expect(events()).toHaveLength(1);
  });

  it('emits from the SLO read routes, once', async () => {
    const a = service('a');
    outage(a, -30 * MIN);
    await app.request(`/services/${a}/slo`);
    expect(events()).toHaveLength(1);
    await app.request(`/services/${a}/slo`);
    await app.request('/slo');
    expect(events()).toHaveLength(1);

    const b = service('b');
    outage(b, -30 * MIN);
    await app.request('/slo');
    expect(events().map((e) => e.service_id)).toEqual([a, b]);
  });

  it('rolls the alert back when recording the event fails', () => {
    const a = service('a');
    outage(a, -30 * MIN);
    db.exec('DROP TABLE webhook_deliveries; DROP TABLE webhook_events');
    expect(() => evaluateBudgetAlerts(db, clock, 14.4)).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM budget_alerts').get()).toEqual({ n: 0 });
  });
});
