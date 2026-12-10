import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { loadMaintenanceWindows } from '../src/routes/maintenance.js';

type W = {
  id: number;
  service_id: number;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  canceled_at: string | null;
  state: string;
};

const HOUR = 3_600_000;
let now: Date;
let app: Hono;
let db: Db;
let svc: number;
let svc2: number;

const at = (h: number): string => new Date(Date.UTC(2026, 5, 1, 12) + h * HOUR).toISOString();
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const create = (service: number, s: number, e: number, extra: object = {}) =>
  json('POST', `/services/${service}/maintenance`, { title: 'Upgrade', starts_at: at(s), ends_at: at(e), ...extra });
const mk = async (service: number, s: number, e: number): Promise<W> => (await (await create(service, s, e)).json()) as W;

beforeEach(async () => {
  now = new Date(at(0));
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
  const mkSvc = async (name: string) =>
    ((await (await json('POST', '/services', { name, owner_team: 't' })).json()) as { id: number }).id;
  svc = await mkSvc('a');
  svc2 = await mkSvc('b');
});

describe('POST /services/:id/maintenance', () => {
  it('creates a scheduled window with defaults', async () => {
    const res = await create(svc, 1, 2);
    expect(res.status).toBe(201);
    const w = (await res.json()) as W;
    expect(w).toMatchObject({ service_id: svc, title: 'Upgrade', description: '', canceled_at: null, state: 'scheduled' });
    expect(w.starts_at).toBe(at(1));
  });
  it('allows a start equal to now', async () => {
    const w = (await (await create(svc, 0, 1)).json()) as W;
    expect(w.state).toBe('active');
  });
  it('rejects a past start', async () => {
    const res = await create(svc, -1, 1);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });
  const body = (startOffsetMs: number) => ({
    title: 'Emergency',
    starts_at: new Date(now.getTime() - startOffsetMs).toISOString(),
    ends_at: at(1),
  });
  it('accepts a start within the 60 s grace and makes the window active', async () => {
    for (const ms of [0, 59_000, 60_000]) {
      db.prepare('DELETE FROM maintenance_windows').run();
      const res = await json('POST', `/services/${svc}/maintenance`, body(ms));
      expect(res.status).toBe(201);
      expect(((await res.json()) as W).state).toBe('active');
    }
  });
  it('rejects a start more than 60 s in the past', async () => {
    const res = await json('POST', `/services/${svc}/maintenance`, body(61_000));
    expect(res.status).toBe(400);
    const j = (await res.json()) as { error: string; issues: { path: string[]; message: string }[] };
    expect(j.error).toBe('invalid request');
    expect(j.issues[0]).toMatchObject({ path: ['starts_at'], message: 'starts_at must not be in the past' });
  });
  it('shows a window started 30 s ago as maintenance on /public/status', async () => {
    await json('POST', `/services/${svc}/maintenance`, body(30_000));
    const res = await app.request('/public/status');
    const j = (await res.json()) as { services: { id: number; status: string }[] };
    expect(j.services.find((s) => s.id === svc)?.status).toBe('maintenance');
  });
  it('caps the title at 120 characters on create', async () => {
    expect((await create(svc, 60, 120, { title: 'a'.repeat(120) })).status).toBe(201);
    const padded = await create(svc, 180, 240, { title: ` ${'a'.repeat(120)} ` });
    expect(padded.status).toBe(201);
    expect(((await padded.json()) as W).title).toBe('a'.repeat(120));
    const res = await create(svc, 300, 360, { title: 'a'.repeat(121) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; maximum: number; message: string }[] };
    expect(body.issues[0]?.path).toEqual(['title']);
    expect(body.issues[0]?.maximum).toBe(120);
    expect(body.issues[0]?.message).toContain('120');
  });

  it('caps the title at 120 characters on PATCH', async () => {
    const a = await mk(svc, 60, 120);
    const patch = (title: string) => json('PATCH', `/maintenance/${a.id}`, { title });
    expect((await patch('a'.repeat(120))).status).toBe(200);
    expect((await patch(` ${'b'.repeat(120)} `)).status).toBe(200);
    const res = await patch('c'.repeat(121));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[]; maximum: number; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path).toEqual(['title']);
    expect(body.issues[0]?.maximum).toBe(120);
    expect(body.issues[0]?.message).toContain('120');
    const got = (await (await json('GET', `/maintenance/${a.id}`)).json()) as { title: string };
    expect(got.title).toBe('b'.repeat(120));
  });

  it('applies the grace to PATCH of a scheduled window', async () => {
    const a = await mk(svc, 5, 6);
    const patch = (ms: number) =>
      json('PATCH', `/maintenance/${a.id}`, { starts_at: new Date(now.getTime() - ms).toISOString() });
    expect((await patch(120_000)).status).toBe(400);
    expect((await patch(30_000)).status).toBe(200);
  });
  it('rejects end <= start', async () => {
    expect((await create(svc, 2, 2)).status).toBe(400);
    expect((await create(svc, 3, 2)).status).toBe(400);
  });
  it('accepts exactly 7 days', async () => {
    expect((await create(svc, 1, 1 + 7 * 24)).status).toBe(201);
  });
  it('rejects 7 days + 1 minute, naming the limit on ends_at', async () => {
    const res = await create(svc, 1, 1 + 7 * 24, { ends_at: new Date(Date.parse(at(1 + 7 * 24)) + 60_000).toISOString() });
    expect(res.status).toBe(400);
    const j = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(j.issues[0]?.message).toContain('7 days');
    expect(j.issues[0]?.path).toEqual(['ends_at']);
  });
  it('trims the title before saving', async () => {
    const res = await create(svc, 1, 2, { title: '  \t Upgrade \n ' });
    expect(res.status).toBe(201);
    const w = (await res.json()) as W;
    expect(w.title).toBe('Upgrade');
    const one = (await (await json('GET', `/maintenance/${w.id}`)).json()) as W;
    expect(one.title).toBe('Upgrade');
    const list = (await (await json('GET', `/services/${svc}/maintenance`)).json()) as W[];
    expect(list.map((x) => x.title)).toEqual(['Upgrade']);
  });
  it('rejects an empty or whitespace-only title and creates nothing', async () => {
    for (const title of ['', '   ', '\t\n']) {
      const res = await create(svc, 1, 2, { title });
      expect(res.status).toBe(400);
      const j = (await res.json()) as { error: string; issues: { path: string[] }[] };
      expect(j.error).toBe('invalid request');
      expect(j.issues[0]?.path).toEqual(['title']);
    }
    const list = (await (await json('GET', `/services/${svc}/maintenance`)).json()) as W[];
    expect(list).toEqual([]);
  });
  it('rejects blank title and bad dates', async () => {
    expect((await create(svc, 1, 2, { title: '  ' })).status).toBe(400);
    expect((await create(svc, 1, 2, { starts_at: 'tomorrow' })).status).toBe(400);
  });
  it('404s for an unknown service', async () => {
    const res = await create(999, 1, 2);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('service 999 not found');
  });
  it('409s on overlap but accepts adjacent windows', async () => {
    const a = await mk(svc, 1, 3);
    const res = await create(svc, 2, 4);
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toContain(String(a.id));
    expect(body).toMatchObject({
      conflicting_window_id: a.id,
      conflicting_starts_at: at(1),
      conflicting_ends_at: at(3),
    });
    expect((await create(svc, 3, 4)).status).toBe(201);
    expect((await create(svc2, 1, 3)).status).toBe(201);
  });
  it('does not let a canceled window block', async () => {
    const a = await mk(svc, 1, 3);
    await json('POST', `/maintenance/${a.id}/cancel`);
    expect((await create(svc, 1, 3)).status).toBe(201);
  });
});

describe('GET endpoints', () => {
  it('gets one window, 404 otherwise', async () => {
    const a = await mk(svc, 1, 2);
    const res = await json('GET', `/maintenance/${a.id}`);
    expect(((await res.json()) as W).id).toBe(a.id);
    expect((await json('GET', '/maintenance/999')).status).toBe(404);
    expect((await json('GET', '/maintenance/abc')).status).toBe(404);
  });
  it('sends Cache-Control: no-store on 200 and 404, not on PATCH', async () => {
    const a = await mk(svc, 1, 2);
    const ok = await json('GET', `/maintenance/${a.id}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    for (const id of ['999', 'abc']) {
      const res = await json('GET', `/maintenance/${id}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    const patched = await json('PATCH', `/maintenance/${a.id}`, { reason: 'x' });
    expect(patched.headers.get('cache-control')).toBeNull();
  });
  it('lists per service and filters by state', async () => {
    const done = await mk(svc, 1, 2);
    const act = await mk(svc, 3, 5);
    const sched = await mk(svc, 8, 9);
    const canc = await mk(svc, 10, 11);
    await json('POST', `/maintenance/${canc.id}/cancel`);
    now = new Date(at(4));
    // `done` was created in the future relative to the original clock; state is derived now.
    const ids = async (q: string) =>
      ((await (await json('GET', `/services/${svc}/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    expect(await ids('')).toEqual([done.id, act.id, sched.id, canc.id]);
    expect(await ids('?state=completed')).toEqual([done.id]);
    expect(await ids('?state=active')).toEqual([act.id]);
    expect(await ids('?state=scheduled')).toEqual([sched.id]);
    expect(await ids('?state=canceled')).toEqual([canc.id]);
    expect((await json('GET', `/services/${svc}/maintenance?state=bogus`)).status).toBe(400);
    expect((await json('GET', '/services/999/maintenance')).status).toBe(404);
  });
  it('caps a service list with limit (1..100) after filtering', async () => {
    const a = await mk(svc, 1, 2);
    await mk(svc2, 3, 4);
    const c = await mk(svc, 5, 6);
    const d = await mk(svc, 7, 8);
    await json('POST', `/maintenance/${a.id}/cancel`);
    const ids = async (q: string) =>
      ((await (await json('GET', `/services/${svc}/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    expect(await ids('?limit=1')).toEqual([a.id]);
    expect(await ids('?limit=100')).toEqual([a.id, c.id, d.id]);
    expect(await ids('')).toEqual([a.id, c.id, d.id]);
    expect(await ids('?limit=1&state=scheduled')).toEqual([c.id]);
    expect((await json('GET', '/services/999/maintenance?limit=1')).status).toBe(404);
  });
  it('rejects a service list limit outside 1..100 naming the bounds', async () => {
    for (const q of ['0', '101', 'abc', '1.5', '']) {
      const res = await json('GET', `/services/${svc}/maintenance?limit=${q}`);
      expect(res.status, q).toBe(400);
      const body = (await res.json()) as { issues: { message: string }[] };
      expect(body.issues[0]?.message).toBe('limit must be an integer between 1 and 100');
    }
  });
  it('lists across services with filters', async () => {
    const a = await mk(svc, 1, 2);
    const b = await mk(svc2, 3, 4);
    const all = (await (await json('GET', '/maintenance')).json()) as W[];
    expect(all.map((w) => w.id)).toEqual([a.id, b.id]);
    const one = (await (await json('GET', `/maintenance?service_id=${svc2}`)).json()) as W[];
    expect(one.map((w) => w.id)).toEqual([b.id]);
    expect(((await (await json('GET', '/maintenance?service_id=999')).json()) as W[]).length).toBe(0);
    expect((await json('GET', '/maintenance?state=nope')).status).toBe(400);
    expect((await json('GET', '/maintenance?service_id=0')).status).toBe(400);
  });
  it('caps the list with limit (1..100) after filtering', async () => {
    const a = await mk(svc, 1, 2);
    const b = await mk(svc2, 3, 4);
    const c = await mk(svc, 5, 6);
    await json('POST', `/maintenance/${a.id}/cancel`);
    const ids = async (q: string) =>
      ((await (await json('GET', `/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    expect(await ids('?limit=1')).toEqual([a.id]);
    expect(await ids('?limit=2')).toEqual([a.id, b.id]);
    expect(await ids('?limit=100')).toEqual([a.id, b.id, c.id]);
    expect(await ids('?limit=1&state=scheduled')).toEqual([b.id]);
    expect(await ids(`?limit=1&service_id=${svc}&state=scheduled`)).toEqual([c.id]);
    expect(await ids('')).toEqual([a.id, b.id, c.id]);
  });
  describe('service list offset', () => {
    const url = (q: string) => `/services/${svc}/maintenance${q}`;
    const ids = async (q: string) => ((await (await json('GET', url(q))).json()) as W[]).map((w) => w.id);
    it('skips windows after the state filter, before limit', async () => {
      const a = await mk(svc, 1, 2);
      await mk(svc2, 3, 4);
      const c = await mk(svc, 5, 6);
      const d = await mk(svc, 7, 8);
      await json('POST', `/maintenance/${a.id}/cancel`);
      expect(await ids('?offset=0')).toEqual(await ids(''));
      expect(await ids('?offset=1')).toEqual([c.id, d.id]);
      expect(await ids('?offset=1&limit=1')).toEqual([c.id]);
      expect(await ids('?offset=1&state=scheduled')).toEqual([d.id]);
      expect(await ids('?offset=10000')).toEqual([]);
      const res = await json('GET', url('?offset=10000'));
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Total-Count')).toBe('3');
    });
    it('rejects an offset outside 0..10000 naming the bounds', async () => {
      for (const q of ['10001', '-1', 'abc']) {
        const res = await json('GET', url(`?offset=${q}`));
        expect(res.status, q).toBe(400);
        const body = (await res.json()) as { issues: { message: string }[] };
        expect(body.issues[0]?.message).toBe('offset must be an integer between 0 and 10000');
      }
    });
    it('is a 404 for an unknown service', async () => {
      expect((await json('GET', '/services/999/maintenance?offset=1')).status).toBe(404);
    });
    it('logs the offset', async () => {
      await mk(svc, 1, 2);
      const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await json('GET', url('?offset=1'));
      const lines = spy.mock.calls.map((a) => String(a[0]));
      spy.mockRestore();
      expect(lines.some((l) => l.startsWith('maintenance.service_list') && l.includes(' offset=1 '))).toBe(true);
    });
  });
  describe('offset', () => {
    const ids = async (q: string) =>
      ((await (await json('GET', `/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    it('skips windows after ordering, before limit', async () => {
      const a = await mk(svc, 1, 2);
      const b = await mk(svc2, 3, 4);
      const c = await mk(svc, 5, 6);
      expect(await ids('?offset=0')).toEqual(await ids(''));
      expect(await ids('?offset=1')).toEqual([b.id, c.id]);
      expect(await ids('?offset=1&limit=1')).toEqual([b.id]);
      expect(await ids('?offset=1&order=desc')).toEqual([b.id, a.id]);
      expect(await ids('?offset=10000')).toEqual([]);
      const res = await json('GET', '/maintenance?offset=1&limit=1');
      expect(res.headers.get('X-Total-Count')).toBe('3');
    });
    it('rejects an offset outside 0..10000 naming the bounds', async () => {
      for (const q of ['10001', '-1', 'abc', '1.5']) {
        const res = await json('GET', `/maintenance?offset=${q}`);
        expect(res.status, q).toBe(400);
        const body = (await res.json()) as { issues: { message: string }[] };
        expect(body.issues[0]?.message).toBe('offset must be an integer between 0 and 10000');
      }
    });
  });
  describe('order', () => {
    const ids = async (q: string) =>
      ((await (await json('GET', `/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    // Created in order x, y, z at advancing clock values; start times are out of creation order.
    const seed = async () => {
      const x = await mk(svc, 5, 6);
      now = new Date(at(1));
      const y = await mk(svc2, 1, 2);
      now = new Date(at(2));
      const z = await mk(svc, 3, 4);
      return { x, y, z };
    };
    it('sorts by created_at in either direction and keeps starts_at order by default', async () => {
      const { x, y, z } = await seed();
      expect(await ids('?order=asc')).toEqual([x.id, y.id, z.id]);
      expect(await ids('?order=desc')).toEqual([z.id, y.id, x.id]);
      expect(await ids('')).toEqual([y.id, z.id, x.id]);
    });
    it('breaks created_at ties by id in the same direction', async () => {
      const a = await mk(svc, 5, 6);
      const b = await mk(svc2, 1, 2);
      const c = await mk(svc, 3, 4);
      expect(await ids('?order=asc')).toEqual([a.id, b.id, c.id]);
      expect(await ids('?order=desc')).toEqual([c.id, b.id, a.id]);
    });
    it('combines with state, service_id, since and limit', async () => {
      const { x, y, z } = await seed();
      const res = await json('GET', '/maintenance?order=desc&limit=1');
      expect(((await res.json()) as W[]).map((w) => w.id)).toEqual([z.id]);
      expect(res.headers.get('X-Total-Count')).toBe('3');
      expect(await ids('?order=asc&limit=2')).toEqual([x.id, y.id]);
      expect(await ids(`?order=desc&service_id=${svc}`)).toEqual([z.id, x.id]);
      expect(await ids('?order=desc&state=scheduled')).toEqual([z.id, x.id]);
      expect(await ids(`?order=desc&since=${encodeURIComponent(at(1))}`)).toEqual([z.id, y.id]);
    });
    it('gives different ETags for the two orders', async () => {
      await seed();
      const tag = async (q: string) => (await json('GET', `/maintenance${q}`)).headers.get('ETag');
      expect(await tag('?order=asc')).not.toBe(await tag('?order=desc'));
    });
    it('rejects any other value with 400 naming order', async () => {
      for (const q of ['bogus', '', 'ASC', 'asc&order=desc']) {
        const res = await json('GET', `/maintenance?order=${q}`);
        expect(res.status, q).toBe(400);
        expect(JSON.stringify(await res.json()), q).toContain('order');
      }
    });
  });
  it('rejects limit outside 1..100 naming the bounds', async () => {
    for (const q of ['0', '101', 'abc', '1.5', '']) {
      const res = await json('GET', `/maintenance?limit=${q}`);
      expect(res.status, q).toBe(400);
      const body = (await res.json()) as { issues: { message: string }[] };
      expect(body.issues[0]?.message).toBe('limit must be an integer between 1 and 100');
    }
  });
  it('filters by since on created_at, inclusive, combined with other filters', async () => {
    const a = await mk(svc, 1, 2);
    now = new Date(at(1));
    const b = await mk(svc2, 3, 4);
    now = new Date(at(2));
    const c = await mk(svc, 5, 6);
    await json('POST', `/maintenance/${c.id}/cancel`);
    const ids = async (q: string) =>
      ((await (await json('GET', `/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    expect(await ids('')).toEqual([a.id, b.id, c.id]);
    expect(await ids(`?since=${at(1)}`)).toEqual([b.id, c.id]);
    expect(await ids(`?since=${at(2)}`)).toEqual([c.id]);
    expect(await ids(`?since=${at(3)}`)).toEqual([]);
    // 13:00Z (at(1)) written as 15:00+02:00
    expect(await ids('?since=2026-06-01T15:00:00.000%2B02:00')).toEqual([b.id, c.id]);
    expect(await ids(`?since=${at(1)}&service_id=${svc}`)).toEqual([c.id]);
    expect(await ids(`?since=${at(1)}&state=canceled`)).toEqual([c.id]);
    expect(await ids(`?since=${at(1)}&state=scheduled`)).toEqual([b.id]);
  });
  it('GET /services/:id/maintenance filters by since on created_at, inclusive', async () => {
    const a = await mk(svc, 1, 2);
    now = new Date(at(1));
    const b = await mk(svc, 5, 6);
    const other = await mk(svc2, 3, 4);
    now = new Date(at(2));
    const c = await mk(svc, 3, 4);
    await json('POST', `/maintenance/${c.id}/cancel`);
    const ids = async (q: string) =>
      ((await (await json('GET', `/services/${svc}/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    expect(other.service_id).toBe(svc2);
    expect(await ids('')).toEqual([a.id, c.id, b.id]);
    expect(await ids(`?since=${at(1)}`)).toEqual([c.id, b.id]);
    expect(await ids(`?since=${at(2)}`)).toEqual([c.id]);
    expect(await ids(`?since=${at(3)}`)).toEqual([]);
    expect(await ids('?since=2026-06-01T15:00:00.000%2B02:00')).toEqual([c.id, b.id]);
    expect(await ids(`?since=${at(1)}&state=canceled`)).toEqual([c.id]);
    expect(await ids(`?since=${at(1)}&limit=1`)).toEqual([c.id]);
  });
  it('GET /services/:id/maintenance rejects a bad since with 400', async () => {
    for (const v of ['garbage', '', '2026-06-01T12:00:00', '2026-06-01']) {
      const res = await json('GET', `/services/${svc}/maintenance?since=${v}`);
      expect(res.status, v).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('since');
    }
    expect((await json('GET', `/services/9999/maintenance?since=${at(1)}`)).status).toBe(404);
    // Query validation runs before the service lookup (as for limit), so this is 400.
    expect((await json('GET', '/services/9999/maintenance?since=garbage')).status).toBe(400);
  });
  it('rejects a bad since with 400 naming the field', async () => {
    for (const v of ['garbage', '', '2026-06-01T12:00:00', '2026-06-01']) {
      const res = await json('GET', `/maintenance?since=${v}`);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('since');
    }
  });
  it('lists sorted by starts_at, ties by id, whatever the filter', async () => {
    // Created out of start order, so id order differs from start order.
    const c = await mk(svc, 5, 6);
    const a = await mk(svc2, 1, 2);
    const b = await mk(svc, 3, 4);
    // Same starts_at on different services: the lower id (e) comes first.
    const e = await mk(svc2, 8, 10);
    const d = await mk(svc, 8, 9);
    await json('POST', `/maintenance/${b.id}/cancel`);
    const ids = async (q: string) =>
      ((await (await json('GET', `/maintenance${q}`)).json()) as W[]).map((w) => w.id);
    expect(await ids('')).toEqual([a.id, b.id, c.id, e.id, d.id]);
    expect(await ids(`?service_id=${svc}`)).toEqual([b.id, c.id, d.id]);
    expect(await ids('?state=scheduled')).toEqual([a.id, c.id, e.id, d.id]);
  });
});

describe('GET /services/:id/maintenance unknown query parameters', () => {
  it('accepts a known parameter', async () => {
    const a = await mk(svc, 1, 2);
    const res = await json('GET', `/services/${svc}/maintenance?state=scheduled`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as W[]).map((w) => w.id)).toEqual([a.id]);
  });
  it('rejects an unknown parameter, naming it, with no-store', async () => {
    const res = await json('GET', `/services/${svc}/maintenance?bogus=1`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(JSON.stringify(await res.json())).toContain('bogus');
  });
  it('rejects a known plus an unknown parameter', async () => {
    const res = await json('GET', `/services/${svc}/maintenance?state=active&bogus=1`);
    expect(res.status).toBe(400);
  });
  it('names every unknown parameter', async () => {
    const body = JSON.stringify(await (await json('GET', `/services/${svc}/maintenance?foo=1&bar=2`)).json());
    expect(body).toContain('foo');
    expect(body).toContain('bar');
  });
});

describe('GET /maintenance unknown query parameters', () => {
  it('accepts a known parameter', async () => {
    const a = await mk(svc, 1, 2);
    const res = await json('GET', '/maintenance?state=scheduled');
    expect(res.status).toBe(200);
    expect(((await res.json()) as W[]).map((w) => w.id)).toEqual([a.id]);
  });
  it('rejects an unknown parameter, naming it, without an etag', async () => {
    const res = await json('GET', '/maintenance?bogus=1');
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
    expect(JSON.stringify(await res.json())).toContain('bogus');
  });
  it('rejects a known plus an unknown parameter', async () => {
    const res = await json('GET', '/maintenance?state=scheduled&bogus=1');
    expect(res.status).toBe(400);
  });
});

describe('GET /maintenance Vary', () => {
  it('sends Vary: Accept-Encoding on 200 and 304', async () => {
    await mk(svc, 1, 2);
    const first = await app.request('/maintenance');
    expect(first.status).toBe(200);
    expect(first.headers.get('vary')).toBe('Accept-Encoding');
    const res = await app.request('/maintenance', {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });
});

describe('GET /maintenance conditional requests', () => {
  const get = (path: string, inm?: string) =>
    app.request(path, { headers: inm ? { 'if-none-match': inm } : {} });

  it('answers a matching If-None-Match with an empty 304', async () => {
    await mk(svc, 1, 2);
    const first = await get('/maintenance');
    const tag = first.headers.get('etag') as string;
    expect(first.status).toBe(200);
    expect(tag.startsWith('W/"')).toBe(true);
    const res = await get('/maintenance', tag);
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(tag);
  });

  it('returns the full body on a mismatch', async () => {
    const w = await mk(svc, 1, 2);
    const res = await get('/maintenance', 'W/"nope"');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toMatch(/^W\//);
    expect(((await res.json()) as W[]).map((x) => x.id)).toEqual([w.id]);
  });

  it('invalidates the old ETag when a window changes', async () => {
    const w = await mk(svc, 1, 2);
    const tag = (await get('/maintenance')).headers.get('etag') as string;
    await json('POST', `/maintenance/${w.id}/cancel`);
    const res = await get('/maintenance', tag);
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(tag);
  });

  it('uses a different ETag per filter and still answers 304', async () => {
    await mk(svc, 1, 2);
    await mk(svc2, 3, 4);
    const all = (await get('/maintenance')).headers.get('etag');
    for (const q of [`?service_id=${svc}`, '?state=active']) {
      const res = await get(`/maintenance${q}`);
      const tag = res.headers.get('etag') as string;
      expect(tag).not.toBe(all);
      expect((await get(`/maintenance${q}`, tag)).status).toBe(304);
    }
  });
});

describe('GET /maintenance X-Total-Count', () => {
  const total = async (q = '') => {
    const res = await json('GET', `/maintenance${q}`);
    return { count: res.headers.get('x-total-count'), body: (await res.json()) as W[] };
  };

  it('is 0 for an empty list', async () => {
    const res = await json('GET', '/maintenance');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('equals the body length for a non-empty list', async () => {
    await mk(svc, 1, 2);
    await mk(svc2, 3, 4);
    await mk(svc, 5, 6);
    const { count, body } = await total();
    expect(count).toBe('3');
    expect(body.length).toBe(3);
  });

  it('counts before limit', async () => {
    await mk(svc, 1, 2);
    await mk(svc2, 3, 4);
    await mk(svc, 5, 6);
    const { count, body } = await total('?limit=2');
    expect(body.length).toBe(2);
    expect(count).toBe('3');
  });

  it('counts only the windows matching the filters', async () => {
    const a = await mk(svc, 1, 2);
    await mk(svc2, 3, 4);
    await mk(svc, 5, 6);
    await json('POST', `/maintenance/${a.id}/cancel`);
    expect((await total(`?service_id=${svc}`)).count).toBe('2');
    expect((await total('?state=scheduled')).count).toBe('2');
    expect((await total('?state=canceled')).count).toBe('1');
    expect((await total(`?service_id=${svc}&state=scheduled&limit=1`)).count).toBe('1');
    expect((await total('?service_id=999')).count).toBe('0');
  });

  it('is sent on a 200 mismatch, absent on 304 and 400', async () => {
    await mk(svc, 1, 2);
    const first = await app.request('/maintenance');
    const tag = first.headers.get('etag') as string;
    const miss = await app.request('/maintenance', { headers: { 'if-none-match': 'W/"nope"' } });
    expect(miss.status).toBe(200);
    expect(miss.headers.get('x-total-count')).toBe('1');
    const hit = await app.request('/maintenance', { headers: { 'if-none-match': tag } });
    expect(hit.status).toBe(304);
    expect(hit.headers.get('x-total-count')).toBeNull();
    const bad = await json('GET', '/maintenance?limit=0');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-total-count')).toBeNull();
  });
});

describe('PATCH /maintenance/:id', () => {
  it('edits any field of a scheduled window', async () => {
    const a = await mk(svc, 1, 2);
    const res = await json('PATCH', `/maintenance/${a.id}`, { title: 'New', starts_at: at(5), ends_at: at(6), description: 'd' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: 'New', starts_at: at(5), ends_at: at(6), description: 'd' });
  });
  it('trims the title before saving', async () => {
    const a = await mk(svc, 1, 2);
    const res = await json('PATCH', `/maintenance/${a.id}`, { title: '  \t Upgrade \n ' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as W).title).toBe('Upgrade');
    const one = (await (await json('GET', `/maintenance/${a.id}`)).json()) as W;
    expect(one.title).toBe('Upgrade');
    const list = (await (await json('GET', `/services/${svc}/maintenance`)).json()) as W[];
    expect(list.map((x) => x.title)).toEqual(['Upgrade']);
  });
  it('rejects an empty or whitespace-only title and leaves the window unchanged', async () => {
    const a = await mk(svc, 1, 2);
    const before = (await (await json('GET', `/maintenance/${a.id}`)).json()) as W;
    for (const title of ['', '   ', '\t\n']) {
      const res = await json('PATCH', `/maintenance/${a.id}`, { title, ends_at: at(1.5) });
      expect(res.status).toBe(400);
      const j = (await res.json()) as { error: string; issues: { path: string[] }[] };
      expect(j.error).toBe('invalid request');
      expect(j.issues[0]?.path).toEqual(['title']);
    }
    const after = (await (await json('GET', `/maintenance/${a.id}`)).json()) as W;
    expect(after).toEqual(before);
  });
  it('validates scheduled edits', async () => {
    const a = await mk(svc, 1, 2);
    expect((await json('PATCH', `/maintenance/${a.id}`, {})).status).toBe(400);
    expect((await json('PATCH', `/maintenance/${a.id}`, { starts_at: at(-1) })).status).toBe(400);
    expect((await json('PATCH', `/maintenance/${a.id}`, { ends_at: at(1) })).status).toBe(400);
    expect((await json('PATCH', `/maintenance/${a.id}`, { ends_at: at(1 + 31 * 24) })).status).toBe(400);
    expect((await json('PATCH', `/maintenance/${a.id}`, { ends_at: at(1 + 7 * 24 + 1) })).status).toBe(400);
  });
  it('409s when an edit overlaps another window, not itself', async () => {
    const a = await mk(svc, 1, 2);
    const b = await mk(svc, 3, 4);
    const clash = await json('PATCH', `/maintenance/${a.id}`, { ends_at: at(3.5) });
    expect(clash.status).toBe(409);
    const body = (await clash.json()) as Record<string, unknown>;
    expect(body.error).toContain(String(b.id));
    expect(body).toMatchObject({
      conflicting_window_id: b.id,
      conflicting_starts_at: at(3),
      conflicting_ends_at: at(4),
    });
    expect((await json('PATCH', `/maintenance/${a.id}`, { ends_at: at(2.5) })).status).toBe(200);
  });
  it('limits an active window to title, description and ends_at', async () => {
    const a = await mk(svc, 0, 2);
    expect((await json('PATCH', `/maintenance/${a.id}`, { starts_at: at(0.5) })).status).toBe(409);
    expect((await json('PATCH', `/maintenance/${a.id}`, { ends_at: at(0) })).status).toBe(400);
    const ok = await json('PATCH', `/maintenance/${a.id}`, { title: 'x', ends_at: at(3) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ title: 'x', ends_at: at(3), state: 'active' });
  });
  it('409s for completed and canceled windows', async () => {
    const a = await mk(svc, 1, 2);
    const b = await mk(svc, 3, 4);
    await json('POST', `/maintenance/${b.id}/cancel`);
    now = new Date(at(5));
    expect((await json('PATCH', `/maintenance/${a.id}`, { title: 'x' })).status).toBe(409);
    expect((await json('PATCH', `/maintenance/${b.id}`, { title: 'x' })).status).toBe(409);
  });
  it('404s for an unknown id', async () => {
    expect((await json('PATCH', '/maintenance/999', { title: 'x' })).status).toBe(404);
  });
});

describe('POST /maintenance/:id/cancel', () => {
  it('cancels a scheduled window, then 409s a second time', async () => {
    const a = await mk(svc, 1, 2);
    const res = await json('POST', `/maintenance/${a.id}/cancel`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: 'canceled', canceled_at: at(0) });
    expect((await json('POST', `/maintenance/${a.id}/cancel`)).status).toBe(409);
  });
  it('sets canceled_at to now for an active window', async () => {
    const a = await mk(svc, 1, 5);
    now = new Date(at(2));
    const w = (await (await json('POST', `/maintenance/${a.id}/cancel`)).json()) as W;
    expect(w.canceled_at).toBe(at(2));
  });
  it('409s for a completed window', async () => {
    const a = await mk(svc, 1, 2);
    now = new Date(at(3));
    expect((await json('POST', `/maintenance/${a.id}/cancel`)).status).toBe(409);
  });
  it('404s for an unknown id', async () => {
    expect((await json('POST', '/maintenance/999/cancel')).status).toBe(404);
  });
});

describe('GET /maintenance/overlaps', () => {
  const get = (from: string, to: string) =>
    json('GET', `/maintenance/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);

  it('returns overlapping windows across services with half-open edges, ordered', async () => {
    await mk(svc, 1, 2); // ends exactly at from: excluded
    const b = await mk(svc2, 3, 5); // starts at from: included
    const a = await mk(svc, 2, 4);
    await mk(svc, 8, 9); // starts exactly at to: excluded
    const res = await get(at(2), at(8));
    expect(res.status).toBe(200);
    const body = (await res.json()) as W[];
    expect(body.map((w) => w.id)).toEqual([a.id, b.id]);
    expect(body[0]?.state).toBe('scheduled');
  });

  it('sends X-Content-Type-Options: nosniff on a 200', async () => {
    const res = await get(at(2), at(8));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends X-Content-Type-Options: nosniff on a 400', async () => {
    const res = await json('GET', `/maintenance/overlaps?to=${encodeURIComponent(at(8))}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('breaks starts_at ties by id', async () => {
    const a = await mk(svc, 3, 4);
    const b = await mk(svc2, 3, 4);
    const body = (await (await get(at(2), at(8))).json()) as W[];
    expect(body.map((w) => w.id)).toEqual([a.id, b.id]);
  });

  it('excludes canceled windows', async () => {
    const a = await mk(svc, 3, 4);
    const b = await mk(svc2, 3, 4);
    await json('POST', `/maintenance/${a.id}/cancel`);
    const body = (await (await get(at(2), at(8))).json()) as W[];
    expect(body.map((w) => w.id)).toEqual([b.id]);
  });

  it('accepts offsets', async () => {
    const w = await mk(svc, 3, 4);
    const body = (await (await get('2026-06-01T16:00:00+02:00', '2026-06-01T20:00:00+02:00')).json()) as W[];
    expect(body.map((x) => x.id)).toEqual([w.id]);
  });

  it.each([
    ['missing from', '/maintenance/overlaps?to=2026-06-02T00:00:00Z', 'from'],
    ['missing to', '/maintenance/overlaps?from=2026-06-02T00:00:00Z', 'to'],
    ['bad from', '/maintenance/overlaps?from=nope&to=2026-06-02T00:00:00Z', 'from'],
    ['bad to', '/maintenance/overlaps?from=2026-06-02T00:00:00Z&to=nope', 'to'],
    ['to == from', '/maintenance/overlaps?from=2026-06-02T00:00:00Z&to=2026-06-02T00:00:00Z', 'to'],
    ['to < from', '/maintenance/overlaps?from=2026-06-02T00:00:00Z&to=2026-06-01T00:00:00Z', 'to'],
  ])('400 naming the field: %s', async (_n, path, field) => {
    const res = await json('GET', path);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[] }[] };
    expect(body.issues[0]?.path).toEqual([field]);
  });

  describe('service_id filter', () => {
    const getFor = (sid: string) =>
      json('GET', `/maintenance/overlaps?from=${encodeURIComponent(at(2))}&to=${encodeURIComponent(at(8))}&service_id=${sid}`);

    it('returns only that service, ordered, skipping canceled', async () => {
      const a = await mk(svc, 4, 5);
      const b = await mk(svc, 3, 4);
      await mk(svc2, 3, 4);
      const c = await mk(svc, 6, 7);
      await json('POST', `/maintenance/${c.id}/cancel`);
      await mk(svc, 8, 9); // starts at to: excluded
      const res = await getFor(String(svc));
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(((await res.json()) as W[]).map((w) => w.id)).toEqual([b.id, a.id]);
    });

    it('returns [] for an unknown service', async () => {
      await mk(svc, 3, 4);
      const res = await getFor('9999');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    });

    it.each(['abc', '0', '-1', '1.5'])('400 naming service_id: %s', async (v) => {
      const res = await getFor(v);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const body = (await res.json()) as { issues: { path: string[] }[] };
      expect(body.issues[0]?.path).toEqual(['service_id']);
    });
  });

  it('does not shadow /maintenance/:id', async () => {
    const w = await mk(svc, 1, 2);
    expect((await json('GET', `/maintenance/${w.id}`)).status).toBe(200);
  });
});

describe('loadMaintenanceWindows', () => {
  it('filters by service and range, including canceled', async () => {
    const a = await mk(svc, 1, 2);
    await mk(svc, 5, 6);
    await mk(svc2, 1, 2);
    await json('POST', `/maintenance/${a.id}/cancel`);
    const rows = loadMaintenanceWindows(db, { serviceId: svc, from: new Date(at(2)), to: new Date(at(7)) });
    expect(rows.map((r) => r.starts_at)).toEqual([at(5)]);
    expect(loadMaintenanceWindows(db, { serviceId: svc }).length).toBe(2);
    expect(loadMaintenanceWindows(db).length).toBe(3);
    expect(loadMaintenanceWindows(db, { excludeCanceled: true }).length).toBe(2);
  });
});

describe('GET /maintenance Cache-Control', () => {
  it('sends no-store on 200, 304 and 400, and not on other routes', async () => {
    const ok = await app.request('/maintenance');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');

    const notModified = await app.request('/maintenance', {
      headers: { 'if-none-match': ok.headers.get('etag') ?? '' },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get('cache-control')).toBe('no-store');

    const bad = await app.request('/maintenance?limit=abc');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');

    const other = await create(svc, 1, 2);
    expect(other.headers.get('cache-control')).toBeNull();
  });
});

describe('GET /maintenance/overlaps Cache-Control', () => {
  it('sends no-store on 200 and 400', async () => {
    const ok = await app.request(`/maintenance/overlaps?from=${at(0)}&to=${at(1)}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');

    const bad = await app.request(`/maintenance/overlaps?from=${at(0)}`);
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /services/:id/maintenance Cache-Control', () => {
  it('sends no-store on 200, 404 and 400, and not on POST', async () => {
    const ok = await app.request(`/services/${svc}/maintenance`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');

    const missing = await app.request('/services/999999/maintenance');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');

    const bad = await app.request(`/services/${svc}/maintenance?limit=abc`);
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');

    const created = await create(svc, 1, 2);
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBeNull();
  });
});

describe('GET /services/:id/maintenance order', () => {
  const get = (q: string, headers: Record<string, string> = {}, service = svc) =>
    app.request(`/services/${service}/maintenance${q}`, { headers });
  const ids = async (q: string) => ((await (await get(q)).json()) as W[]).map((w) => w.id);
  // Created x, y, z at advancing clock values; start times are out of creation order.
  const seed = async () => {
    const x = await mk(svc, 5, 6);
    now = new Date(at(1));
    const y = await mk(svc, 1, 2);
    now = new Date(at(2));
    const z = await mk(svc, 3, 4);
    await mk(svc2, 7, 8);
    return { x, y, z };
  };
  it('sorts by created_at either way and keeps starts_at order by default', async () => {
    const { x, y, z } = await seed();
    expect(await ids('?order=asc')).toEqual([x.id, y.id, z.id]);
    expect(await ids('?order=desc')).toEqual([z.id, y.id, x.id]);
    expect(await ids('')).toEqual([y.id, z.id, x.id]);
  });
  it('breaks created_at ties by id in the same direction', async () => {
    const a = await mk(svc, 5, 6);
    const b = await mk(svc, 1, 2);
    const c = await mk(svc, 3, 4);
    expect(await ids('?order=asc')).toEqual([a.id, b.id, c.id]);
    expect(await ids('?order=desc')).toEqual([c.id, b.id, a.id]);
  });
  it('combines with state, since and limit', async () => {
    const { x, y, z } = await seed();
    const res = await get('?order=desc&limit=1');
    expect(((await res.json()) as W[]).map((w) => w.id)).toEqual([z.id]);
    expect(res.headers.get('X-Total-Count')).toBe('3');
    await json('POST', `/maintenance/${y.id}/cancel`);
    expect(await ids('?order=desc&state=scheduled')).toEqual([z.id, x.id]);
    expect(await ids(`?order=desc&since=${encodeURIComponent(at(1))}`)).toEqual([z.id, y.id]);
  });
  it('gives different ETags per order and still answers 304', async () => {
    await seed();
    const asc = (await get('?order=asc')).headers.get('ETag') as string;
    expect(asc).not.toBe((await get('?order=desc')).headers.get('ETag'));
    const res = await get('?order=asc', { 'if-none-match': asc });
    expect(res.status).toBe(304);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });
  it('rejects any other value with 400 naming order', async () => {
    for (const q of ['bogus', '', 'ASC', 'asc&order=desc']) {
      const res = await get(`?order=${q}`);
      expect(res.status, q).toBe(400);
      expect(JSON.stringify(await res.json()), q).toContain('order');
    }
  });
  it('validates before the 404 for an unknown service', async () => {
    expect((await get('?order=bogus', {}, 9999)).status).toBe(400);
    expect((await get('?order=asc', {}, 9999)).status).toBe(404);
  });
});

describe('GET /services/:id/maintenance ETag', () => {
  const list = (service: number, inm?: string) =>
    app.request(`/services/${service}/maintenance`, { headers: inm === undefined ? {} : { 'if-none-match': inm } });

  it('sends a weak ETag that is stable across requests', async () => {
    await create(svc, 1, 2);
    const a = await list(svc);
    expect(a.status).toBe(200);
    expect(a.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(a.headers.get('cache-control')).toBe('no-store');
    expect((await list(svc)).headers.get('etag')).toBe(a.headers.get('etag'));
  });
  it('answers 304 with no body when If-None-Match matches', async () => {
    await create(svc, 1, 2);
    const tag = (await list(svc)).headers.get('etag') as string;
    const res = await list(svc, tag);
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(tag);
    expect((await list(svc, '*')).status).toBe(304);
  });
  it('answers 200 with the full body on a mismatch', async () => {
    await create(svc, 1, 2);
    const res = await list(svc, 'W/"nope"');
    expect(res.status).toBe(200);
    expect(((await res.json()) as W[]).length).toBe(1);
  });
  it('changes the ETag when a window is created or edited', async () => {
    const w = await mk(svc, 1, 2);
    const t1 = (await list(svc)).headers.get('etag') as string;
    await create(svc, 3, 4);
    const res = await list(svc, t1);
    expect(res.status).toBe(200);
    const t2 = res.headers.get('etag') as string;
    expect(t2).not.toBe(t1);
    await json('PATCH', `/maintenance/${w.id}`, { title: 'Other' });
    expect((await list(svc, t2)).status).toBe(200);
  });
  it('404s an unknown service without an ETag', async () => {
    const res = await list(9999, '*');
    expect(res.status).toBe(404);
    expect(res.headers.get('etag')).toBeNull();
  });
});

describe('GET /services/:id/maintenance X-Total-Count', () => {
  const list = (service: number | string, q = '', inm?: string) =>
    app.request(`/services/${service}/maintenance${q}`, { headers: inm === undefined ? {} : { 'if-none-match': inm } });

  it('is 0 for an empty list', async () => {
    const res = await list(svc);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it("counts only the service's own windows", async () => {
    await mk(svc, 1, 2);
    await mk(svc, 3, 4);
    await mk(svc, 5, 6);
    await mk(svc2, 1, 2);
    const res = await list(svc);
    expect(res.headers.get('x-total-count')).toBe('3');
    expect(((await res.json()) as W[]).length).toBe(3);
  });

  it('counts before limit', async () => {
    await mk(svc, 1, 2);
    await mk(svc, 3, 4);
    await mk(svc, 5, 6);
    const res = await list(svc, '?limit=2');
    expect(((await res.json()) as W[]).length).toBe(2);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('counts the windows matching the state filter', async () => {
    const a = await mk(svc, 1, 2);
    await mk(svc, 3, 4);
    await json('POST', `/maintenance/${a.id}/cancel`);
    expect((await list(svc, '?state=canceled')).headers.get('x-total-count')).toBe('1');
    expect((await list(svc, '?state=scheduled')).headers.get('x-total-count')).toBe('1');
    expect((await list(svc, '?state=completed')).headers.get('x-total-count')).toBe('0');
  });

  it('is sent on 304 and absent on 400 and 404', async () => {
    await mk(svc, 1, 2);
    const tag = (await list(svc)).headers.get('etag') as string;
    const hit = await list(svc, '', tag);
    expect(hit.status).toBe(304);
    expect(hit.headers.get('x-total-count')).toBe('1');
    const bad = await list(svc, '?limit=0');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-total-count')).toBeNull();
    const missing = await list(99999);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-total-count')).toBeNull();
  });
});

describe('GET /services/:id/maintenance log count', () => {
  const list = (service: number, q = '') => json('GET', `/services/${service}/maintenance${q}`);

  it('logs count=0 total=0 for empty list', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await list(svc);
    expect(res.status).toBe(200);
    expect((await res.json()) as W[]).toEqual([]);

    const lines = spy.mock.calls.map((a) => String(a[0]));
    spy.mockRestore();

    const matches = lines.filter((l) => l.startsWith('maintenance.service_list'));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatch(/ count=0 total=0 ms=\d+$/);
  });

  it('logs count=3 total=3 for non-empty list', async () => {
    await mk(svc, 1, 2);
    await mk(svc, 3, 4);
    await mk(svc, 5, 6);
    await mk(svc2, 1, 2);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await list(svc);
    expect(res.status).toBe(200);
    expect(((await res.json()) as W[])).toHaveLength(3);

    const lines = spy.mock.calls.map((a) => String(a[0]));
    spy.mockRestore();

    const matches = lines.filter((l) => l.startsWith('maintenance.service_list'));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatch(/ count=3 total=3 ms=\d+$/);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    await mk(svc, 1, 2);
    await mk(svc, 3, 4);
    await mk(svc, 5, 6);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await list(svc, '?limit=2');
    expect(res.status).toBe(200);
    expect(((await res.json()) as W[])).toHaveLength(2);

    const lines = spy.mock.calls.map((a) => String(a[0]));
    spy.mockRestore();

    const matches = lines.filter((l) => l.startsWith('maintenance.service_list'));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatch(/ count=2 total=3 ms=\d+$/);
  });
});

describe('GET /maintenance X-Content-Type-Options', () => {
  it('is nosniff on 200', async () => {
    const res = await json('GET', '/maintenance');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('is nosniff on validator 400', async () => {
    const res = await json('GET', '/maintenance?state=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('is nosniff on 304', async () => {
    const first = await json('GET', '/maintenance');
    const etag = first.headers.get('etag')!;
    const res = await app.request('/maintenance', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('GET /services/:id/maintenance X-Content-Type-Options', () => {
  it('is nosniff on 200, 404, 400 and 304', async () => {
    const ok = await app.request(`/services/${svc}/maintenance`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');

    const missing = await app.request('/services/999999/maintenance');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-content-type-options')).toBe('nosniff');

    const bad = await app.request(`/services/${svc}/maintenance?limit=abc`);
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');

    const tag = ok.headers.get('etag') as string;
    const cached = await app.request(`/services/${svc}/maintenance`, { headers: { 'if-none-match': tag } });
    expect(cached.status).toBe(304);
    expect(cached.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('POST /services/:id/maintenance content type', () => {
  const body = () => JSON.stringify({ title: 'Upgrade', starts_at: at(1), ends_at: at(2) });
  const post = (service: number | string, headers: Record<string, string>, raw: string = body()) =>
    app.request(`/services/${service}/maintenance`, { method: 'POST', headers, body: raw });
  const count = async () => ((await (await app.request(`/services/${svc}/maintenance`)).json()) as W[]).length;

  it('answers 415 for text/plain and creates nothing', async () => {
    const res = await post(svc, { 'content-type': 'text/plain' });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({
      error: 'unsupported media type',
      detail: 'Content-Type must be application/json',
    });
    expect(await count()).toBe(0);
  });

  it('answers 415 without a Content-Type', async () => {
    expect((await post(svc, {})).status).toBe(415);
    expect(await count()).toBe(0);
  });

  it('accepts application/json, with parameters too', async () => {
    expect((await post(svc, { 'content-type': 'application/json' })).status).toBe(201);
    expect(
      (await post(svc, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ title: 'B', starts_at: at(5), ends_at: at(6) }))).status,
    ).toBe(201);
  });

  it('answers 404 before 415 for an unknown service', async () => {
    expect((await post(999999, { 'content-type': 'text/plain' })).status).toBe(404);
  });

  it('still answers 400 for malformed JSON', async () => {
    expect((await post(svc, { 'content-type': 'application/json' }, '{nope')).status).toBe(400);
  });
});
