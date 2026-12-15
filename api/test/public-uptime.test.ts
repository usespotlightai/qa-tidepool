import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

type Body = { days: number; services: { id: number; name: string; days: { date: string; uptime_percent: number }[] }[] };
const H = 3_600_000;
let now: Date;
let app: Hono;
let db: Db;
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const mkSvc = async (name: string) =>
  ((await (await json('POST', '/services', { name, owner_team: 'secret-team' })).json()) as { id: number }).id;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  now = new Date(Date.UTC(2026, 5, 10, 12));
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
});

describe('GET /public/uptime', () => {
  it('has only public keys, services by id, 90 entries each (even when new)', async () => {
    const a = await mkSvc('a');
    const b = await mkSvc('b');
    await json('POST', '/incidents', { service_id: a, title: 'x', severity: 'SEV1' });
    now = new Date(now.getTime() + 6 * H);
    const res = await app.request('/public/uptime');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body;
    expect(Object.keys(body).sort()).toEqual(['days', 'services']);
    expect(body.days).toBe(90);
    expect(body.services.map((s) => s.id)).toEqual([a, b]);
    for (const s of body.services) {
      expect(Object.keys(s).sort()).toEqual(['days', 'id', 'name']);
      expect(s.days).toHaveLength(90);
      expect(Object.keys(s.days[0]!).sort()).toEqual(['date', 'uptime_percent']);
    }
    expect(body.services[0]!.days[89]!.uptime_percent).toBe(66.667);
    expect(body.services[1]!.days[89]!.uptime_percent).toBe(100);
  });

  it('loads incidents and windows once regardless of service count', async () => {
    for (const n of ['a', 'b', 'c']) await mkSvc(n);
    const spy = vi.spyOn(db, 'prepare');
    await app.request('/public/uptime');
    const sqls = spy.mock.calls.map((c) => String(c[0]));
    expect(sqls.filter((q) => q.includes('FROM incidents'))).toHaveLength(1);
    expect(sqls.filter((q) => q.includes('FROM maintenance_windows'))).toHaveLength(1);
  });

  describe('?service_id=', () => {
    it('returns only that service, identical to the unfiltered entry', async () => {
      const a = await mkSvc('a');
      const b = await mkSvc('b');
      const c = await mkSvc('c');
      await json('POST', '/incidents', { service_id: b, title: 'x', severity: 'SEV1' });
      now = new Date(now.getTime() + 6 * H);
      const all = (await (await app.request('/public/uptime')).json()) as Body;
      for (const s of [a, b, c]) {
        const res = await app.request(`/public/uptime?service_id=${s}`);
        const body = (await res.json()) as Body;
        expect(body.days).toBe(90);
        expect(body.services).toEqual([all.services.find((x) => x.id === s)]);
      }
    });

    it('includes one with a SEV1 and one with a maintenance window', async () => {
      const sev1 = await mkSvc('sev1');
      const maint = await mkSvc('maint');
      const at = (h: number): string => new Date(now.getTime() + h * H).toISOString();
      await json('POST', '/incidents', { service_id: sev1, title: 'x', severity: 'SEV1' });
      await json('POST', `/services/${maint}/maintenance`, { title: 'Upgrade', starts_at: at(0), ends_at: at(1) });
      now = new Date(now.getTime() + 6 * H);
      const res1 = await app.request(`/public/uptime?service_id=${sev1}`);
      const body1 = (await res1.json()) as Body;
      expect(body1.services[0]?.id).toBe(sev1);
      expect(body1.services[0]?.days[89]?.uptime_percent).toBe(66.667);
      const res2 = await app.request(`/public/uptime?service_id=${maint}`);
      const body2 = (await res2.json()) as Body;
      expect(body2.services[0]?.id).toBe(maint);
      expect(body2.services[0]?.days[89]?.uptime_percent).toBe(100);
    });

    it('gives an empty list for an unknown id', async () => {
      await mkSvc('a');
      const res = await app.request('/public/uptime?service_id=999');
      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(body.days).toBe(90);
      expect(body.services).toEqual([]);
    });

    it('gives an empty list for an archived id', async () => {
      const a = await mkSvc('a');
      await json('POST', `/services/${a}/archive`);
      const res = await app.request(`/public/uptime?service_id=${a}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(body.days).toBe(90);
      expect(body.services).toEqual([]);
    });

    it('combines with ?days=', async () => {
      const a = await mkSvc('a');
      const b = await mkSvc('b');
      await json('POST', '/incidents', { service_id: a, title: 'x', severity: 'SEV1' });
      now = new Date(now.getTime() + 6 * H);
      const res = await app.request(`/public/uptime?service_id=${a}&days=7`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(body.days).toBe(7);
      expect(body.services).toHaveLength(1);
      expect(body.services[0]?.id).toBe(a);
      expect(body.services[0]?.days).toHaveLength(7);
    });

    it.each(['0', '-1', '1.5', 'abc', '', '1&service_id=2'])('rejects service_id=%s with 400', async (v) => {
      await mkSvc('a');
      const res = await app.request(`/public/uptime?service_id=${v}`);
      expect(res.status).toBe(400);
      expect(Object.keys((await res.json()) as object).sort()).toEqual(['error', 'issues']);
    });

    it('rejects a repeated value with 400', async () => {
      expect((await app.request('/public/uptime?service_id=1&service_id=2')).status).toBe(400);
    });

    it('sends no-store and nosniff on 200 and 400', async () => {
      const a = await mkSvc('a');
      for (const q of [`service_id=${a}`, 'service_id=abc']) {
        const res = await app.request(`/public/uptime?${q}`);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      }
    });

    it('ETag differs between filtered and unfiltered', async () => {
      const a = await mkSvc('a');
      await mkSvc('b');
      const all = await app.request('/public/uptime');
      const filtered = await app.request(`/public/uptime?service_id=${a}`);
      expect(all.headers.get('etag')).not.toBe(filtered.headers.get('etag'));
    });

    it('If-None-Match on a filtered request gives 304', async () => {
      const a = await mkSvc('a');
      const first = await app.request(`/public/uptime?service_id=${a}`);
      expect(first.status).toBe(200);
      const etag = first.headers.get('etag');
      const second = await app.request(`/public/uptime?service_id=${a}`, {
        headers: { 'if-none-match': etag ?? '' },
      });
      expect(second.status).toBe(304);
      expect(second.headers.get('etag')).toBe(etag);
    });

    it('logs the filter', async () => {
      const log = vi.spyOn(console, 'log');
      const a = await mkSvc('a');
      log.mockClear();
      await app.request(`/public/uptime?service_id=${a}`);
      const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('public.uptime'))!;
      expect(JSON.parse(line)).toMatchObject({ event: 'public.uptime', services: 1, service_id: a });
    });
  });
});

describe('GET /public/uptime Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await app.request('/public/uptime');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.exec('DROP TABLE services');
    const res = await app.request('/public/uptime');
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
