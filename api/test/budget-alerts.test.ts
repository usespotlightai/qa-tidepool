import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { downtimeByService, evaluateBudgetAlerts } from '../src/budget-alerts.js';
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

  it('sets X-Total-Count to the number of alerts, absent on 400 and 404', async () => {
    const a = service('a');
    const empty = await app.request(`/services/${a}/alerts`);
    expect(empty.headers.get('x-total-count')).toBe('0');
    expect(await empty.json()).toEqual([]);
    const inc = outage(a, -30 * MIN, null);
    await get(`/services/${a}/slo`);
    db.prepare('UPDATE incidents SET resolved_at = ? WHERE id = ?').run(iso(-20 * MIN), inc);
    clock = new Date(NOW.getTime() + 2 * HOUR);
    await get(`/services/${a}/slo`);
    outage(a, 2 * HOUR - 10 * MIN, null);
    await get('/slo');
    const both = await app.request(`/services/${a}/alerts`);
    expect(both.headers.get('x-total-count')).toBe('2');
    expect(await both.json()).toHaveLength(2);
    const since = await app.request(`/services/${a}/alerts?since=${encodeURIComponent(iso(HOUR))}`);
    expect(since.headers.get('x-total-count')).toBe('1');
    expect(await since.json()).toHaveLength(1);
    expect((await app.request(`/services/${a}/alerts?since=nope`)).headers.has('x-total-count')).toBe(false);
    expect((await app.request('/services/99/alerts')).headers.has('x-total-count')).toBe(false);
  });

  it('sends X-Content-Type-Options: nosniff on 200, 400 and 404', async () => {
    const a = service('a');
    const ok = await app.request(`/services/${a}/alerts`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    const bad = await app.request(`/services/${a}/alerts?since=garbage`);
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
    const missing = await app.request('/services/99/alerts');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('maintenance windows', () => {
  const window = (serviceId: number, start: number, end: number, canceled: number | null = null): number =>
    Number(
      db
        .prepare(
          `INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, canceled_at, created_at, updated_at)
           VALUES (?, 'w', ?, ?, ?, ?, ?)`,
        )
        .run(serviceId, iso(start), iso(end), canceled === null ? null : iso(canceled), iso(-30 * 24 * HOUR), iso(-30 * 24 * HOUR))
        .lastInsertRowid,
    );

  it('resolves an open alert once a window covers the outage', () => {
    const a = service('a');
    outage(a, -30 * MIN, null);
    expect(evaluateBudgetAlerts(db, clock, 14.4).opened).toBe(1);
    window(a, -2 * HOUR, HOUR);
    expect(evaluateBudgetAlerts(db, clock, 14.4)).toEqual({ opened: 0, resolved: 1 });
  });

  it('does not open an alert while a window covers the outage', () => {
    const a = service('a');
    window(a, -2 * HOUR, HOUR);
    outage(a, -30 * MIN, null);
    expect(evaluateBudgetAlerts(db, clock, 14.4)).toEqual({ opened: 0, resolved: 0 });
  });

  it('ignores canceled-before-start and future windows, honours cancel-while-active', async () => {
    const a = service('a');
    outage(a, -30 * MIN, null);
    window(a, -2 * HOUR, HOUR, -3 * HOUR);
    window(a, HOUR, 2 * HOUR);
    expect(evaluateBudgetAlerts(db, clock, 14.4).opened).toBe(1);
    window(a, -25 * MIN, 2 * HOUR, -20 * MIN);
    const r = await get(`/services/${a}/slo`);
    expect(r.error_budget.used_seconds).toBeCloseTo(25 * 60, 6);
  });

  it('GET /slo and GET /services/:id/slo agree; services without windows are unchanged', async () => {
    const a = service('a');
    const b = service('b');
    outage(a, -30 * MIN, null);
    outage(b, -30 * MIN, null);
    window(a, -2 * HOUR, HOUR);
    const all = await get('/slo');
    expect(all[0]).toEqual(await get(`/services/${a}/slo`));
    expect(all[1]).toEqual(await get(`/services/${b}/slo`));
    expect(all[0].error_budget.used_seconds).toBe(0);
    expect(all[0].burn_rate['1h']).toBe(0);
    expect(all[1].error_budget.used_seconds).toBeCloseTo(30 * 60, 6);
  });

  it('GET /slo runs a constant number of window queries', async () => {
    for (let i = 0; i < 4; i++) window(service(`s${i}`), -2 * HOUR, HOUR);
    const seen: string[] = [];
    const orig = db.prepare.bind(db);
    (db as any).prepare = (sql: string) => {
      seen.push(sql);
      return orig(sql);
    };
    await app.request('/slo');
    (db as any).prepare = orig;
    expect(seen.filter((q) => q.includes('maintenance_windows')).length).toBeLessThanOrEqual(2);
  });

  it('downtimeByService returns per-service downtime for a range, maintenance excluded', () => {
    const a = service('a');
    const b = service('b');
    const c = service('c');
    outage(a, -3 * HOUR, -2 * HOUR);
    outage(b, -3 * HOUR, -2 * HOUR);
    window(b, -150 * MIN, -2 * HOUR);
    const m = downtimeByService(db, new Date(NOW.getTime() - 4 * HOUR), new Date(NOW.getTime() - HOUR), clock);
    expect(m.get(a)).toBe(HOUR);
    expect(m.get(b)).toBe(30 * MIN);
    expect(m.get(c)).toBe(0);
    expect(downtimeByService(db, new Date(NOW.getTime() - 4 * HOUR), clock, clock, a).size).toBe(1);
  });

  describe('?since=', () => {
    const insert = (serviceId: number, at: string, resolved: string | null = null) =>
      db
        .prepare(
          'INSERT INTO budget_alerts (service_id, triggered_at, resolved_at, burn_rate_1h, threshold) VALUES (?, ?, ?, ?, ?)',
        )
        .run(serviceId, at, resolved, 20, 14.4);
    const ids = async (path: string) => (await get(path)).map((x: any) => x.id);

    it('is inclusive and excludes older alerts', async () => {
      const a = service('a');
      insert(a, iso(-3 * HOUR), iso(-170 * MIN));
      insert(a, iso(-2 * HOUR), iso(-110 * MIN));
      insert(a, iso(-HOUR));
      expect(await ids(`/services/${a}/alerts?since=${iso(-2 * HOUR)}`)).toEqual([3, 2]);
      expect(await ids(`/services/${a}/alerts?since=${iso(HOUR)}`)).toEqual([]);
    });

    it('treats an offset form as the same instant', async () => {
      const a = service('a');
      insert(a, '2026-06-30T09:00:00.000Z', '2026-06-30T09:30:00.000Z');
      insert(a, '2026-06-30T10:00:00.000Z');
      expect(await ids(`/services/${a}/alerts?since=2026-06-30T12:00:00%2B02:00`)).toEqual([2]);
      expect(await ids(`/services/${a}/alerts?since=2026-06-30T10:00:00Z`)).toEqual([2]);
    });

    it('filters on triggered_at, not resolved_at, and ignores other services', async () => {
      const a = service('a');
      const b = service('b');
      insert(a, iso(-3 * HOUR), iso(-MIN));
      insert(a, iso(-HOUR));
      insert(b, iso(-HOUR));
      expect(await ids(`/services/${a}/alerts?since=${iso(-2 * HOUR)}`)).toEqual([2]);
    });

    it.each(['garbage', '', '2026-06-01T12:00:00', '2026-06-01'])('400s on since=%s', async (v) => {
      const a = service('a');
      const res = await app.request(`/services/${a}/alerts?since=${encodeURIComponent(v)}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.error).toBe('invalid request');
      expect(JSON.stringify(body.issues)).toContain('since');
    });

    it('accepts the known since parameter', async () => {
      const a = service('a');
      const res = await app.request(`/services/${a}/alerts?since=${encodeURIComponent(iso(-HOUR))}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-total-count')).toBe('0');
    });

    it.each(['foo=1', `since=${encodeURIComponent('2026-06-01T12:00:00Z')}&foo=1`])('400s naming an unknown parameter: %s', async (q) => {
      const a = service('a');
      const res = await app.request(`/services/${a}/alerts?${q}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.error).toBe('invalid request');
      expect(JSON.stringify(body.issues)).toContain('foo');
      expect(res.headers.get('x-total-count')).toBeNull();
      expect(res.headers.get('cache-control')).toBe('no-store');
    });

    it('400s on an unknown parameter before the service lookup', async () => {
      expect((await app.request('/services/99/alerts?foo=1')).status).toBe(400);
    });

    it('validates before the service lookup', async () => {
      expect((await app.request('/services/99/alerts?since=nope')).status).toBe(400);
      expect((await app.request(`/services/99/alerts?since=${iso(0)}`)).status).toBe(404);
    });
  });
});

describe('GET /services/:id/alerts Cache-Control', () => {
  it('is no-store on a 200', async () => {
    const id = service('cc-ok');
    const res = await app.request(`/services/${id}/alerts`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a 404', async () => {
    const res = await app.request('/services/9999/alerts');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a validation 400', async () => {
    const id = service('cc-bad');
    const res = await app.request(`/services/${id}/alerts?since=garbage`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is also set on GET /services/:id/slo', async () => {
    const id = service('cc-slo');
    const res = await app.request(`/services/${id}/slo`);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
