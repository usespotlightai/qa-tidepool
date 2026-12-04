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
