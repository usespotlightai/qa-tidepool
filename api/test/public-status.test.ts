import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

type S = {
  id: number;
  name: string;
  status: string;
  active_maintenance: Record<string, string> | null;
  next_maintenance: Record<string, string> | null;
};
type Body = { generated_at: string; services: S[] };

const HOUR = 3_600_000;
let now: Date;
let app: Hono;
let db: Db;
const at = (h: number): string => new Date(Date.UTC(2026, 5, 1, 12) + h * HOUR).toISOString();
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const mkSvc = async (name: string) =>
  ((await (await json('POST', '/services', { name, owner_team: 'secret-team' })).json()) as { id: number }).id;
const window = async (service: number, s: number, e: number, title = 'Upgrade') =>
  (await (await json('POST', `/services/${service}/maintenance`, { title, starts_at: at(s), ends_at: at(e) })).json()) as {
    id: number;
  };
const incident = (service: number, severity: string) =>
  json('POST', '/incidents', { service_id: service, title: 'x', severity });
const status = async (): Promise<Body> => (await app.request('/public/status')).json() as Promise<Body>;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  now = new Date(at(0));
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
});

const MIN = 60_000;
const probe = async (service: number, ok: boolean, ageMs = 0, name = 'p1') => {
  const res = await json('POST', '/probes/results', {
    results: [
      {
        probe: name,
        service_id: service,
        url: 'https://secret.example/health',
        ok,
        status_code: ok ? 200 : 500,
        latency_ms: 123,
        error: ok ? null : 'boom-error',
        checked_at: new Date(now.getTime() - ageMs).toISOString(),
      },
    ],
  });
  expect(res.status).toBe(201);
};
const statusOf = async (id: number): Promise<string | undefined> =>
  (await status()).services.find((s) => s.id === id)?.status;

describe('GET /public/status with probes', () => {
  it('fresh failing probe -> degraded; no results -> operational', async () => {
    const a = await mkSvc('a');
    const b = await mkSvc('b');
    await probe(a, false, MIN);
    expect(await statusOf(a)).toBe('degraded');
    expect(await statusOf(b)).toBe('operational');
  });

  it('stale failing probe is ignored; exactly 3 min still counts', async () => {
    const a = await mkSvc('a');
    await probe(a, false, 3 * MIN + 1);
    expect(await statusOf(a)).toBe('operational');
    const b = await mkSvc('b');
    await probe(b, false, 3 * MIN);
    expect(await statusOf(b)).toBe('degraded');
  });

  it('maintenance wins, SEV1 wins', async () => {
    const m = await mkSvc('m');
    const o = await mkSvc('o');
    await probe(m, false);
    await probe(o, false);
    await window(m, 0, 1);
    await incident(o, 'SEV1');
    expect(await statusOf(m)).toBe('maintenance');
    expect(await statusOf(o)).toBe('outage');
  });

  it('passing probe does not override an open SEV3', async () => {
    const a = await mkSvc('a');
    await incident(a, 'SEV3');
    await probe(a, true);
    expect(await statusOf(a)).toBe('degraded');
  });

  it('one failing probe among several is enough', async () => {
    const a = await mkSvc('a');
    await probe(a, true, 0, 'good');
    await probe(a, false, 0, 'bad');
    expect(await statusOf(a)).toBe('degraded');
  });

  it('latest result wins: old failure then newer pass is operational', async () => {
    const a = await mkSvc('a');
    await probe(a, false, 2 * MIN);
    await probe(a, true, MIN);
    expect(await statusOf(a)).toBe('operational');
  });

  it('exposes no probe fields and leaves uptime unchanged', async () => {
    const a = await mkSvc('a');
    const before = await (await app.request('/public/uptime')).text();
    await probe(a, false);
    const text = JSON.stringify(await status());
    for (const k of ['secret.example', 'boom-error', 'latency', 'probe', '123']) expect(text).not.toContain(k);
    expect(Object.keys((await status()).services[0] as S).sort()).toEqual([
      'active_maintenance',
      'id',
      'name',
      'next_maintenance',
      'status',
    ]);
    expect(await (await app.request('/public/uptime')).text()).toBe(before);
  });

  describe('uptime and archived services', () => {
    type U = { days: number; services: { id: number }[] };
    const uptime = async (): Promise<U> => (await app.request('/public/uptime')).json() as Promise<U>;

    it('omits archived services and brings them back on unarchive', async () => {
      const a = await mkSvc('a');
      const b = await mkSvc('b');
      await incident(b, 'SEV1');
      await json('POST', `/services/${b}/archive`);
      expect((await uptime()).services.map((s) => s.id)).toEqual([a]);
      await json('POST', `/services/${b}/unarchive`);
      expect((await uptime()).services.map((s) => s.id)).toEqual([a, b]);
    });

    it('returns an empty list when every service is archived', async () => {
      const a = await mkSvc('a');
      await json('POST', `/services/${a}/archive`);
      const res = await app.request('/public/uptime');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ days: 90, services: [] });
    });
  });

  describe('uptime ?days=', () => {
    type D = { days: number; services: { id: number; days: { date: string; uptime_percent: number }[] }[] };
    const get = async (q = ''): Promise<D> => (await app.request(`/public/uptime${q}`)).json() as Promise<D>;

    it('defaults to 90 days', async () => {
      await mkSvc('a');
      const body = await get();
      expect(body.days).toBe(90);
      expect(body.services[0]!.days).toHaveLength(90);
    });

    it('returns the last N days, matching the tail of the 90-day response', async () => {
      await mkSvc('a');
      const full = await get();
      const body = await get('?days=30');
      expect(body.days).toBe(30);
      expect(body.services[0]!.days).toHaveLength(30);
      expect(body.services[0]!.days).toEqual(full.services[0]!.days.slice(-30));
      expect(body.services[0]!.days.at(-1)!.date).toBe(at(0).slice(0, 10));
    });

    it('accepts the bounds 1 and 90', async () => {
      await mkSvc('a');
      expect((await get('?days=1')).services[0]!.days).toHaveLength(1);
      expect((await get('?days=90')).services[0]!.days).toHaveLength(90);
    });

    it.each(['0', '91', '-1', 'abc', '1.5', '', '1&days=2'])('rejects days=%s with the uniform 400', async (v) => {
      const res = await app.request(`/public/uptime?days=${v}`);
      expect(res.status).toBe(400);
      expect(Object.keys((await res.json()) as object).sort()).toEqual(['error', 'issues']);
    });

    it('ignores an incident older than the window', async () => {
      const a = await mkSvc('a');
      now = new Date(at(0).slice(0, 10) + 'T12:00:00.000Z');
      now = new Date(now.getTime() - 45 * 24 * HOUR);
      const id = ((await (await incident(a, 'SEV1')).json()) as { id: number }).id;
      now = new Date(now.getTime() + HOUR);
      await json('POST', `/incidents/${id}/acknowledge`);
      now = new Date(now.getTime() + HOUR);
      await json('POST', `/incidents/${id}/resolve`);
      now = new Date(at(0));
      const full = await get();
      expect(full.services[0]!.days.some((d) => d.uptime_percent < 100)).toBe(true);
      const body = await get('?days=30');
      expect(body.services[0]!.days.every((d) => d.uptime_percent === 100)).toBe(true);
    });
  });

  it('logs probe_down count', async () => {
    const log = vi.spyOn(console, 'log');
    const a = await mkSvc('a');
    await probe(a, false);
    log.mockClear();
    await app.request('/public/status');
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({ event: 'public.status', services: 1, outage: 0, degraded: 1, maintenance: 0, probe_down: 1, service_id: null, archived_hidden: 0 }),
    );
  });
});

describe('GET /public/status', () => {
  it('returns an empty list for an empty system', async () => {
    const res = await app.request('/public/status');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ generated_at: at(0), services: [] });
  });

  it('derives each status', async () => {
    const [op, deg, out, maint, sev4] = [
      await mkSvc('op'),
      await mkSvc('deg'),
      await mkSvc('out'),
      await mkSvc('maint'),
      await mkSvc('sev4'),
    ];
    await incident(deg, 'SEV3');
    await incident(out, 'SEV1');
    await incident(sev4, 'SEV4');
    await window(maint, 0, 1);
    const body = await status();
    expect(body.services.map((s) => [s.id, s.status])).toEqual([
      [op, 'operational'],
      [deg, 'degraded'],
      [out, 'outage'],
      [maint, 'maintenance'],
      [sev4, 'operational'],
    ]);
  });

  it('orders by id and reports generated_at from the clock', async () => {
    await mkSvc('z');
    await mkSvc('a');
    const body = await status();
    expect(body.generated_at).toBe(at(0));
    expect(body.services.map((s) => s.name)).toEqual(['z', 'a']);
  });

  it('active window beats an open SEV1 and exposes only public window fields', async () => {
    const s = await mkSvc('a');
    await incident(s, 'SEV1');
    await window(s, 0, 2, 'Now');
    await window(s, 3, 4, 'Later');
    const [svc] = (await status()).services;
    expect(svc?.status).toBe('maintenance');
    expect(svc?.active_maintenance?.title).toBe('Now');
    expect(svc?.next_maintenance?.title).toBe('Later');
  });

  it('ignores resolved incidents', async () => {
    const s = await mkSvc('a');
    const i = (await (await incident(s, 'SEV1')).json()) as { id: number };
    await json('POST', `/incidents/${i.id}/acknowledge`, {});
    await json('POST', `/incidents/${i.id}/resolve`, {});
    expect((await status()).services[0]?.status).toBe('operational');
  });

  it('ignores canceled windows', async () => {
    const s = await mkSvc('a');
    const active = await window(s, 0, 2);
    await json('POST', `/maintenance/${active.id}/cancel`);
    const later = await window(s, 3, 4);
    await json('POST', `/maintenance/${later.id}/cancel`);
    expect((await status()).services[0]).toMatchObject({
      status: 'operational',
      active_maintenance: null,
      next_maintenance: null,
    });
  });

  it('treats a window ending exactly now as over', async () => {
    const s = await mkSvc('a');
    await window(s, 0, 1);
    now = new Date(at(1));
    expect((await status()).services[0]).toMatchObject({
      status: 'operational',
      active_maintenance: null,
      next_maintenance: null,
    });
  });

  it('next_maintenance is the earliest scheduled window', async () => {
    const s = await mkSvc('a');
    await window(s, 5, 6, 'Second');
    await window(s, 2, 3, 'First');
    const [svc] = (await status()).services;
    expect(svc?.next_maintenance?.title).toBe('First');
    expect(svc?.active_maintenance).toBeNull();
  });

  it('exposes exactly the public keys', async () => {
    const s = await mkSvc('a');
    await incident(s, 'SEV2');
    await window(s, 0, 1);
    await window(s, 2, 3);
    const body = await status();
    expect(Object.keys(body).sort()).toEqual(['generated_at', 'services']);
    const svc = body.services[0] as S;
    expect(Object.keys(svc).sort()).toEqual(['active_maintenance', 'id', 'name', 'next_maintenance', 'status']);
    const win = ['description', 'ends_at', 'starts_at', 'title'];
    expect(Object.keys(svc.active_maintenance ?? {}).sort()).toEqual(win);
    expect(Object.keys(svc.next_maintenance ?? {}).sort()).toEqual(win);
    const text = JSON.stringify(body);
    for (const k of ['owner_team', 'secret-team', 'priority', 'slo_target', 'severity', 'SEV']) {
      expect(text).not.toContain(k);
    }
  });

  it('uses a fixed number of queries', async () => {
    const count = async (): Promise<number> => {
      const spy = vi.spyOn(db, 'prepare');
      await app.request('/public/status');
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return n;
    };
    const first = await mkSvc('a');
    const one = await count();
    for (let i = 0; i < 4; i++) {
      const s = await mkSvc(`s${i}`);
      await incident(s, 'SEV2');
      await window(s, 1 + i * 2, 2 + i * 2);
    }
    await window(first, 0, 1);
    expect(await count()).toBe(one);
  });

  it('logs one summary line per request', async () => {
    const log = vi.spyOn(console, 'log');
    log.mockClear();
    const s = await mkSvc('a');
    await incident(s, 'SEV1');
    log.mockClear();
    await app.request('/public/status');
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({ event: 'public.status', services: 1, outage: 1, degraded: 0, maintenance: 0, probe_down: 0, service_id: null, archived_hidden: 0 }),
    );
  });

  it('is rate limited like other routes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const limited = createApp(openDb(':memory:'), { now: () => now, rateLimit: { max: 2, windowMs: 60000 } });
    expect((await limited.request('/public/status')).status).toBe(200);
    expect((await limited.request('/public/status')).status).toBe(200);
    const res = await limited.request('/public/status');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });
});

describe('GET /public/status Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await app.request('/public/status');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.exec('DROP TABLE services');
    const res = await app.request('/public/status');
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  describe('?service_id=', () => {
    it('returns only that service, identical to the unfiltered entry', async () => {
      const a = await mkSvc('a');
      const b = await mkSvc('b');
      const c = await mkSvc('c');
      await window(a, -1, 1);
      await incident(b, 'SEV1');
      const all = await status();
      for (const s of [a, b, c]) {
        const res = await app.request(`/public/status?service_id=${s}`);
        const body = (await res.json()) as Body;
        expect(body.services).toEqual([all.services.find((x) => x.id === s)]);
      }
    });

    it('is not affected by another service probe being down', async () => {
      const a = await mkSvc('a');
      const b = await mkSvc('b');
      await probe(a, false);
      const one = (await (await app.request(`/public/status?service_id=${a}`)).json()) as Body;
      expect(one.services[0]?.status).toBe('degraded');
      const other = (await (await app.request(`/public/status?service_id=${b}`)).json()) as Body;
      expect(other.services[0]?.status).toBe('operational');
    });

    it('gives an empty list for an unknown id', async () => {
      await mkSvc('a');
      const res = await app.request('/public/status?service_id=999');
      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(body.services).toEqual([]);
      expect(typeof body.generated_at).toBe('string');
    });

    it.each(['abc', '0', '-1', '1.5', ''])('rejects %j with 400', async (v) => {
      expect((await app.request(`/public/status?service_id=${v}`)).status).toBe(400);
    });

    it('rejects a repeated value with 400', async () => {
      expect((await app.request('/public/status?service_id=1&service_id=2')).status).toBe(400);
    });

    it('sends no-store and same-origin on 200 and 400', async () => {
      const a = await mkSvc('a');
      for (const q of [`service_id=${a}`, 'service_id=abc']) {
        const res = await app.request(`/public/status?${q}`);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      }
    });

    it('logs the filter', async () => {
      const log = vi.spyOn(console, 'log');
      const a = await mkSvc('a');
      log.mockClear();
      await app.request(`/public/status?service_id=${a}`);
      expect(log).toHaveBeenCalledWith(
        JSON.stringify({ event: 'public.status', services: 1, outage: 0, degraded: 0, maintenance: 0, probe_down: 0, service_id: a, archived_hidden: 0 }),
      );
    });
  });
});
