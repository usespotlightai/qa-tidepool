import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import type { ServiceMetrics } from '../src/domain/metrics.js';

interface MetricsBody {
  uptime_seconds: number;
  services: ServiceMetrics[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = new Date('2026-06-15T00:00:00Z');

let app: Hono;
let db: Db;
let a: number;
let b: number;

const addService = (name: string): number =>
  Number(
    db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'team')
      .lastInsertRowid,
  );

const addIncident = (
  serviceId: number,
  created: string,
  ack: string | null = null,
  res: string | null = null,
): void => {
  db.prepare(
    `INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, resolved_at)
     VALUES (?, 't', 'SEV2', 'triggered', ?, ?, ?)`,
  ).run(serviceId, created, ack, res);
};

const get = async (query = ''): Promise<Response> => app.request(`/metrics${query}`);
const body = async (query = ''): Promise<MetricsBody> => {
  const res = await get(query);
  expect(res.status).toBe(200);
  return (await res.json()) as MetricsBody;
};
const metrics = async (query = ''): Promise<ServiceMetrics[]> => (await body(query)).services;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date(FIXED_NOW) });
  a = addService('alpha');
  b = addService('beta');
});

describe('GET /metrics', () => {
  it('computes MTTA and MTTR, excluding missing timestamps from means', async () => {
    addIncident(a, '2026-03-01T00:00:00.000Z', '2026-03-01T00:01:00.000Z', '2026-03-01T01:00:00.000Z');
    addIncident(a, '2026-03-02T00:00:00.000Z', '2026-03-02T00:03:00.000Z', '2026-03-02T03:00:00.000Z');
    addIncident(a, '2026-03-03T00:00:00.000Z');
    const [first] = await metrics('?from=2026-03-01T00:00:00Z&to=2026-03-31T00:00:00Z');
    expect(first).toEqual({
      service_id: a,
      service_name: 'alpha',
      incident_count: 3,
      mtta_seconds: 120,
      mttr_seconds: 7200,
    });
  });

  it('returns nulls for unacknowledged incidents and includes services with none', async () => {
    addIncident(a, '2026-03-01T00:00:00.000Z');
    const res = await metrics('?from=2026-03-01T00:00:00Z&to=2026-03-31T00:00:00Z');
    expect(res).toEqual([
      { service_id: a, service_name: 'alpha', incident_count: 1, mtta_seconds: null, mttr_seconds: null },
      { service_id: b, service_name: 'beta', incident_count: 0, mtta_seconds: null, mttr_seconds: null },
    ]);
  });

  it('filters by window, inclusive at both bounds', async () => {
    addIncident(a, '2026-03-01T00:00:00.000Z');
    addIncident(a, '2026-03-10T00:00:00.000Z');
    addIncident(a, '2026-03-20T00:00:00.000Z');
    addIncident(a, '2026-04-20T00:00:00.000Z');
    const res = await metrics('?from=2026-03-01T00:00:00.000Z&to=2026-03-20T00:00:00.000Z');
    expect(res[0]?.incident_count).toBe(3);
  });

  it('normalises offset bounds to UTC', async () => {
    addIncident(a, '2026-03-01T00:30:00.000Z');
    // 01:00+02:00 is 23:00Z the previous day; window 23:00Z..01:00Z contains 00:30Z
    const res = await metrics('?from=2026-03-01T01:00:00%2B02:00&to=2026-03-01T01:00:00Z');
    expect(res[0]?.incident_count).toBe(1);
    const none = await metrics('?from=2026-03-01T01:00:00%2B00:00&to=2026-03-01T03:00:00%2B02:00');
    expect(none[0]?.incident_count).toBe(0);
  });

  it('defaults to the last 30 days', async () => {
    const ago = (days: number): string => new Date(FIXED_NOW.getTime() - days * DAY_MS).toISOString();
    addIncident(a, ago(29));
    addIncident(a, ago(31));
    expect((await metrics())[0]?.incident_count).toBe(1);
  });

  it('defaults to as the injected now', async () => {
    // An incident 1 hour after fixed-now should be excluded when using default bounds
    const oneHourAfter = new Date(FIXED_NOW.getTime() + 60 * 60 * 1000).toISOString();
    addIncident(a, oneHourAfter);
    expect((await metrics())[0]?.incident_count).toBe(0);
  });

  it('explicit from/to ignores the injected clock', async () => {
    // Create incidents that are outside the default range but within explicit bounds
    const twoMonthsAgo = new Date(FIXED_NOW.getTime() - 60 * DAY_MS).toISOString();
    addIncident(a, twoMonthsAgo);
    // Should be excluded with defaults but included with explicit bounds
    expect((await metrics())[0]?.incident_count).toBe(0);
    const from = new Date(FIXED_NOW.getTime() - 70 * DAY_MS).toISOString();
    const to = FIXED_NOW.toISOString();
    expect((await metrics(`?from=${from}&to=${to}`))[0]?.incident_count).toBe(1);
  });

  it('filters by service_id', async () => {
    addIncident(a, FIXED_NOW.toISOString());
    const one = await metrics(`?service_id=${b}`);
    expect(one).toHaveLength(1);
    expect(one[0]?.service_name).toBe('beta');
  });

  it('returns 404 naming the id for an unknown service_id', async () => {
    const res = await get('?service_id=999');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'service 999 not found' });
    expect((await get('?service_id=999&from=2026-03-01T00:00:00Z&to=2026-03-02T00:00:00Z')).status).toBe(404);
  });

  it('returns 200 with a zero count for an existing service with no incidents', async () => {
    const one = await metrics(`?service_id=${b}`);
    expect(one).toEqual([
      { service_id: b, service_name: 'beta', incident_count: 0, mtta_seconds: null, mttr_seconds: null },
    ]);
  });

  it('validates from/to before looking up the service', async () => {
    expect((await get('?service_id=999&from=2026-03-02T00:00:00Z&to=2026-03-01T00:00:00Z')).status).toBe(400);
  });

  it('reports uptime_seconds as a non-negative integer', async () => {
    const all = await body();
    expect(Number.isInteger(all.uptime_seconds)).toBe(true);
    expect(all.uptime_seconds).toBeGreaterThanOrEqual(0);
  });

  it.each([
    ['invalid from', '?from=nope'],
    ['invalid to', '?to=2026-13-45'],
    ['from after to', '?from=2026-03-02T00:00:00Z&to=2026-03-01T00:00:00Z'],
    ['non-numeric service_id', '?service_id=abc'],
  ])('returns 400 for %s', async (_name, query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
  });

  it('days=7 gives a 7-day window', async () => {
    const ago = (days: number): string => new Date(FIXED_NOW.getTime() - days * DAY_MS).toISOString();
    addIncident(a, ago(6)); // Inside
    addIncident(a, ago(7)); // On boundary
    addIncident(a, ago(8)); // Outside
    const res = await metrics('?days=7');
    expect(res[0]?.incident_count).toBe(2);
  });

  it('days=1 is accepted', async () => {
    const ago = (days: number): string => new Date(FIXED_NOW.getTime() - days * DAY_MS).toISOString();
    addIncident(a, ago(0.5));
    addIncident(a, ago(1.5));
    const res = await metrics('?days=1');
    expect(res[0]?.incident_count).toBe(1);
  });

  it('days=90 is accepted', async () => {
    const ago = (days: number): string => new Date(FIXED_NOW.getTime() - days * DAY_MS).toISOString();
    addIncident(a, ago(89));
    addIncident(a, ago(91));
    const res = await metrics('?days=90');
    expect(res[0]?.incident_count).toBe(1);
  });

  it.each([
    ['days=0', '?days=0'],
    ['days=91', '?days=91'],
    ['days=-1', '?days=-1'],
    ['days=1.5', '?days=1.5'],
    ['days=abc', '?days=abc'],
    ['days repeated', '?days=1&days=2'],
  ])('returns 400 for %s', async (_name, query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
  });

  it('days with from is 400', async () => {
    const res = await get('?days=7&from=2026-03-01T00:00:00Z');
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.issues).toBeDefined();
    const issues = body.issues as Array<Record<string, unknown>>;
    expect(issues.some((i) => Array.isArray(i.path) && i.path[0] === 'days')).toBe(true);
  });

  it('days with from and to is 400', async () => {
    const res = await get('?days=7&from=2026-03-01T00:00:00Z&to=2026-03-31T00:00:00Z');
    expect(res.status).toBe(400);
  });

  it('days with to alone is allowed', async () => {
    const res = await metrics('?days=7&to=2026-06-10T00:00:00Z');
    expect(res).toBeDefined();
  });

  it('days=7 with to creates window ending at to', async () => {
    const ago = (days: number): string => new Date(FIXED_NOW.getTime() - days * DAY_MS).toISOString();
    // Create incidents at various times
    addIncident(a, ago(13)); // 2026-06-02, outside the 7-day window ending at 2026-06-10
    addIncident(a, ago(5)); // 2026-06-10, inside the 7-day window ending at 2026-06-10
    const to = new Date(FIXED_NOW.getTime() - 5 * DAY_MS).toISOString();
    const res = await metrics(`?days=7&to=${to}`);
    expect(res[0]?.incident_count).toBe(1);
  });

  it('defaults to 30 days when neither from nor days is provided', async () => {
    const ago = (days: number): string => new Date(FIXED_NOW.getTime() - days * DAY_MS).toISOString();
    addIncident(a, ago(29));
    addIncident(a, ago(31));
    expect((await metrics())[0]?.incident_count).toBe(1);
  });

  it('returns no-store for 400 on days validation', async () => {
    const res = await get('?days=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
