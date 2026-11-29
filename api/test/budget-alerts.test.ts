import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { evaluateBudgetAlerts } from '../src/budget-alerts.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (offset: number): string => new Date(NOW.getTime() + offset).toISOString();

let app: Hono;
let db: Db;
let clock: Date;

beforeEach(() => {
  clock = NOW;
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
});

const get = async (path: string) => (await app.request(path)).json() as Promise<any>;
const service = (name: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'team').lastInsertRowid);
const outage = (serviceId: number, startOffset: number, endOffset: number | null): number =>
  Number(
    db
      .prepare(
        'INSERT INTO incidents (service_id, title, severity, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(serviceId, 't', 'SEV1', endOffset === null ? 'triggered' : 'resolved', iso(startOffset), endOffset === null ? null : iso(endOffset))
      .lastInsertRowid,
  );
const count = (serviceId: number): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM budget_alerts WHERE service_id = ?').get(serviceId) as { n: number }).n;

describe('evaluateBudgetAlerts', () => {
  it('records exactly one alert across repeated evaluations', () => {
    const a = service('a');
    outage(a, -30 * MIN, null);
    expect(evaluateBudgetAlerts(db, clock, 14.4)).toEqual({ opened: 1, resolved: 0 });
    expect(evaluateBudgetAlerts(db, clock, 14.4)).toEqual({ opened: 0, resolved: 0 });
    expect(count(a)).toBe(1);
    const row = db.prepare('SELECT * FROM budget_alerts').get() as Record<string, unknown>;
    expect(row).toMatchObject({ service_id: a, triggered_at: NOW.toISOString(), resolved_at: null, threshold: 14.4 });
    expect(row.burn_rate_1h).toBeGreaterThanOrEqual(14.4);
  });

  it('closes the alert below threshold and opens a second one on a second crossing', () => {
    const a = service('a');
    const inc = outage(a, -30 * MIN, null);
    evaluateBudgetAlerts(db, clock, 14.4);
    db.prepare('UPDATE incidents SET resolved_at = ?, status = ? WHERE id = ?').run(iso(-20 * MIN), 'resolved', inc);
    clock = new Date(NOW.getTime() + 2 * HOUR);
    expect(evaluateBudgetAlerts(db, clock, 14.4)).toEqual({ opened: 0, resolved: 1 });
    expect(evaluateBudgetAlerts(db, clock, 14.4).resolved).toBe(0);
    const [first] = db.prepare('SELECT * FROM budget_alerts').all() as { resolved_at: string }[];
    expect(first?.resolved_at).toBe(clock.toISOString());
    outage(a, 2 * HOUR - 10 * MIN, null);
    expect(evaluateBudgetAlerts(db, clock, 14.4).opened).toBe(1);
    expect(count(a)).toBe(2);
  });

  it('isolates services', () => {
    const a = service('a');
    const b = service('b');
    outage(a, -30 * MIN, null);
    evaluateBudgetAlerts(db, clock, 14.4);
    expect(count(a)).toBe(1);
    expect(count(b)).toBe(0);
  });

  it('cascades on service delete', () => {
    const a = service('a');
    outage(a, -30 * MIN, null);
    evaluateBudgetAlerts(db, clock, 14.4);
    db.prepare('DELETE FROM incidents').run();
    db.prepare('DELETE FROM services WHERE id = ?').run(a);
    expect(count(a)).toBe(0);
  });
});

describe('alert API', () => {
  it('records one alert across repeated requests and exposes it', async () => {
    const a = service('a');
    const b = service('b');
    expect((await get(`/services/${a}/slo`)).alert).toBeNull();
    outage(a, -30 * MIN, null);
    for (let i = 0; i < 3; i++) await get('/slo');
    const one = await get(`/services/${a}/slo`);
    expect(one.alert).toEqual({ id: 1, triggered_at: NOW.toISOString(), burn_rate_1h: expect.any(Number), threshold: 14.4 });
    const all = await get('/slo');
    expect(all.map((r: any) => r.alert !== null)).toEqual([true, false]);
    const list = await get(`/services/${a}/alerts`);
    expect(list).toHaveLength(1);
    expect(await get(`/services/${b}/alerts`)).toEqual([]);
  });

  it('lists open and resolved alerts newest first', async () => {
    const a = service('a');
    const inc = outage(a, -30 * MIN, null);
    await get(`/services/${a}/slo`);
    db.prepare('UPDATE incidents SET resolved_at = ? WHERE id = ?').run(iso(-20 * MIN), inc);
    clock = new Date(NOW.getTime() + 2 * HOUR);
    expect((await get(`/services/${a}/slo`)).alert).toBeNull();
    outage(a, 2 * HOUR - 10 * MIN, null);
    await get('/slo');
    const list = await get(`/services/${a}/alerts`);
    expect(list.map((x: any) => [x.id, x.resolved_at === null])).toEqual([[2, true], [1, false]]);
  });

  it('honours the threshold option', async () => {
    const a = service('a');
    outage(a, -30 * MIN, null);
    const high = createApp(db, { now: () => clock, sloBurnThreshold: 100000 });
    expect(((await (await high.request(`/services/${a}/slo`)).json()) as any).alert).toBeNull();
    const low = createApp(db, { now: () => clock, sloBurnThreshold: 1 });
    expect(((await (await low.request(`/services/${a}/slo`)).json()) as any).alert.threshold).toBe(1);
  });

  it('returns 404 for unknown or non-numeric service ids', async () => {
    expect((await app.request('/services/99/alerts')).status).toBe(404);
    expect((await app.request('/services/abc/alerts')).status).toBe(404);
  });
});
