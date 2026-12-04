import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

type Report = {
  service_id: number;
  service_name: string;
  window_days: number;
  slo_target: number;
  availability_percent: number;
  error_budget: { total_seconds: number; used_seconds: number; remaining_seconds: number };
  burn_rate: { '1h': number; '6h': number };
};

const NOW = new Date('2026-06-30T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let app: Hono;
let db: Db;
let clock: Date;

beforeEach(() => {
  clock = NOW;
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const service = async (name = 'checkout'): Promise<number> =>
  ((await (await send('POST', '/services', { name, owner_team: 'payments' })).json()) as { id: number }).id;

const incident = (serviceId: number, severity: string, startAgo: number, endAgo: number | null): void => {
  db.prepare(
    'INSERT INTO incidents (service_id, title, severity, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    serviceId,
    't',
    severity,
    endAgo === null ? 'triggered' : 'resolved',
    ago(startAgo),
    endAgo === null ? null : ago(endAgo),
  );
};

const get = async (id: number): Promise<Report> => {
  const res = await send('GET', `/services/${id}/slo`);
  expect(res.status).toBe(200);
  return (await res.json()) as Report;
};

const getAll = async (): Promise<Report[]> => {
  const res = await send('GET', '/slo');
  expect(res.status).toBe(200);
  return (await res.json()) as Report[];
};

// Both endpoints must agree, so every scenario is checked through each.
const both = async (id: number): Promise<Report[]> => [await get(id), (await getAll()).find((r) => r.service_id === id) as Report];

describe('GET /services/:id/slo', () => {
  it('returns 404 for an unknown or non-numeric service', async () => {
    const unknown = await send('GET', '/services/999/slo');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'service 999 not found' });
    const bad = await send('GET', '/services/abc/slo');
    expect(bad.status).toBe(404);
    expect(await bad.json()).toEqual({ error: 'service abc not found' });
  });

  it('sends Cache-Control: no-store on success and on errors', async () => {
    const id = await service();
    const ok = await send('GET', `/services/${id}/slo`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    for (const bad of ['999', 'abc']) {
      const res = await send('GET', `/services/${bad}/slo`);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect((await send('GET', '/slo')).headers.get('cache-control')).toBe('no-store');
  });

  it('reports a full budget with no incidents', async () => {
    const id = await service();
    for (const r of await both(id)) {
      expect(r.service_id).toBe(id);
      expect(r.service_name).toBe('checkout');
      expect(r.window_days).toBe(30);
      expect(r.slo_target).toBe(99.9);
      expect(r.availability_percent).toBe(100);
      expect(r.error_budget.used_seconds).toBe(0);
      expect(r.error_budget.total_seconds).toBeCloseTo(2592, 6);
      expect(r.error_budget.remaining_seconds).toBeCloseTo(2592, 6);
      expect(r.burn_rate).toEqual({ '1h': 0, '6h': 0 });
    }
  });

  it('counts resolved and open incidents (open runs to now)', async () => {
    const id = await service();
    incident(id, 'SEV1', 2 * DAY, 2 * DAY - 10 * MIN); // 600 s
    incident(id, 'SEV2', 5 * MIN, null); // 300 s
    for (const r of await both(id)) {
      expect(r.error_budget.used_seconds).toBeCloseTo(900, 6);
      expect(r.error_budget.remaining_seconds).toBeCloseTo(2592 - 900, 6);
      expect(r.availability_percent).toBeCloseTo(100 * (1 - 900 / (30 * 86400)), 9);
    }
  });

  it('counts overlapping incidents once', async () => {
    const id = await service();
    incident(id, 'SEV1', 3 * DAY, 3 * DAY - 20 * MIN);
    incident(id, 'SEV2', 3 * DAY - 10 * MIN, 3 * DAY - 30 * MIN);
    for (const r of await both(id)) expect(r.error_budget.used_seconds).toBeCloseTo(30 * 60, 6);
  });

  it('ignores SEV3 and SEV4', async () => {
    const id = await service();
    incident(id, 'SEV3', 2 * DAY, 2 * DAY - HOUR);
    incident(id, 'SEV4', 30 * MIN, null);
    for (const r of await both(id)) {
      expect(r.availability_percent).toBe(100);
      expect(r.burn_rate).toEqual({ '1h': 0, '6h': 0 });
    }
  });

  it('uses a custom target set by PATCH', async () => {
    const id = await service();
    incident(id, 'SEV1', 2 * DAY, 2 * DAY - 10 * MIN);
    expect((await send('PATCH', `/services/${id}`, { slo_target: 99 })).status).toBe(200);
    for (const r of await both(id)) {
      expect(r.slo_target).toBe(99);
      expect(r.error_budget.total_seconds).toBeCloseTo(25920, 6);
      expect(r.error_budget.remaining_seconds).toBeCloseTo(25920 - 600, 6);
    }
  });

  it('differs between 1h and 6h burn rates', async () => {
    const id = await service();
    incident(id, 'SEV1', 30 * MIN, 0); // 30 min in the last hour
    incident(id, 'SEV2', 4 * HOUR, 4 * HOUR - 60 * MIN); // 60 min in the last 6h only
    for (const r of await both(id)) {
      // allowed = 0.001; 1h: 30/60 = 0.5 -> 500; 6h: 90/360 = 0.25 -> 250
      expect(r.burn_rate['1h']).toBeCloseTo(500, 6);
      expect(r.burn_rate['6h']).toBeCloseTo(250, 6);
    }
  });

  it('excludes incidents older than the window and clips one straddling its start', async () => {
    const id = await service();
    incident(id, 'SEV1', 40 * DAY, 39 * DAY);
    incident(id, 'SEV1', 30 * DAY + 10 * MIN, 30 * DAY - 5 * MIN); // 5 min inside
    for (const r of await both(id)) expect(r.error_budget.used_seconds).toBeCloseTo(300, 6);
  });

  it('reports negative remaining_seconds when overspent', async () => {
    const id = await service();
    incident(id, 'SEV1', 2 * DAY, 2 * DAY - HOUR); // 3600 s > 2592 s
    for (const r of await both(id)) {
      expect(r.error_budget.used_seconds).toBeCloseTo(3600, 6);
      expect(r.error_budget.remaining_seconds).toBeCloseTo(2592 - 3600, 6);
    }
  });

  it('follows the injected clock', async () => {
    const id = await service();
    incident(id, 'SEV1', 30 * MIN, null);
    expect((await get(id)).error_budget.used_seconds).toBeCloseTo(1800, 6);
    clock = new Date(NOW.getTime() + HOUR);
    expect((await get(id)).error_budget.used_seconds).toBeCloseTo(5400, 6);
  });
});

describe('GET /slo', () => {
  it('sends X-Content-Type-Options: nosniff on success and on a 400', async () => {
    const ok = await send('GET', '/slo');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    const bad = await send('GET', '/slo?limit=0');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('returns [] with no services', async () => {
    expect(await getAll()).toEqual([]);
  });

  it('lists services sorted by name, case-insensitively, and attributes incidents to the right one', async () => {
    const charlie = await service('charlie');
    const alpha = await service('Alpha');
    const bravo = await service('bravo');
    incident(alpha, 'SEV1', 2 * DAY, 2 * DAY - 10 * MIN);
    const all = await getAll();
    expect(all.map((r) => r.service_name)).toEqual(['Alpha', 'bravo', 'charlie']);
    expect(all.map((r) => r.service_id)).toEqual([alpha, bravo, charlie]);
    expect(all.map((r) => r.service_id)).not.toEqual([alpha, bravo, charlie].sort((x, y) => x - y));
    expect(all.map((r) => Math.round(r.error_budget.used_seconds))).toEqual([600, 0, 0]);
  });

  it('lists all services by name and attributes incidents to the right one', async () => {
    const a = await service('a');
    const b = await service('b');
    const c = await service('c');
    incident(b, 'SEV1', 2 * DAY, 2 * DAY - 10 * MIN);
    incident(c, 'SEV2', 3 * DAY, 3 * DAY - 20 * MIN);
    const all = await getAll();
    expect(all.map((r) => r.service_id)).toEqual([a, b, c]);
    expect(all.map((r) => r.service_name)).toEqual(['a', 'b', 'c']);
    expect(all.map((r) => Math.round(r.error_budget.used_seconds))).toEqual([0, 600, 1200]);
  });

  describe('limit', () => {
    const names = (body: unknown): string[] => (body as Report[]).map((r) => r.service_name);

    it('returns the first service by name order with limit=1', async () => {
      await service('beta');
      await service('Alpha');
      await service('gamma');
      const res = await send('GET', '/slo?limit=1');
      expect(res.status).toBe(200);
      expect(names(await res.json())).toEqual(['Alpha']);
    });

    it('caps at 100 with limit=100 and returns everything without limit', async () => {
      for (let i = 0; i < 101; i++) await service(`svc-${String(i).padStart(3, '0')}`);
      const capped = await send('GET', '/slo?limit=100');
      expect(capped.status).toBe(200);
      expect(((await capped.json()) as Report[]).length).toBe(100);
      const all = await send('GET', '/slo');
      expect(((await all.json()) as Report[]).length).toBe(101);
    });

    it.each(['0', '101', 'abc', '1.5', ''])('rejects limit=%s with a 400 naming the bounds', async (v) => {
      await service('a');
      const res = await send('GET', `/slo?limit=${v}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { message: string }[] };
      expect(body.error).toBe('invalid request');
      if (v === '0' || v === '101') expect(body.issues[0]?.message).toContain('between 1 and 100');
    });
  });
});

describe('GET /slo ETag', () => {
  const get = (path: string, inm?: string) =>
    app.request(path, { headers: inm === undefined ? {} : { 'if-none-match': inm } });

  it('answers a matching If-None-Match with 304 and no body', async () => {
    await service();
    const first = await get('/slo');
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag') ?? '';
    expect(etag).toMatch(/^W\/"[0-9a-f]+"$/);
    for (const inm of [etag, etag.slice(2), `W/"nope", ${etag}`, '*']) {
      const res = await get('/slo', inm);
      expect(res.status).toBe(304);
      expect(await res.text()).toBe('');
      expect(res.headers.get('etag')).toBe(etag);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('answers a mismatch with 200, the full body and an ETag', async () => {
    await service();
    const res = await get('/slo', 'W/"nope"');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toMatch(/^W\//);
    expect(await res.json()).toHaveLength(1);
  });

  it('gives a 400 with no ETag for a bad limit', async () => {
    const res = await get('/slo?limit=0', '*');
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
  });
});
