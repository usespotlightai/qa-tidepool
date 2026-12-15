import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const H = 3_600_000;
let now: Date;
let app: Hono;
let db: Db;
let logs: unknown[][];
let svc: number;
let incident: number;

const get = (path = '/public/uptime', headers: Record<string, string> = {}) => app.request(path, { headers });
const etagOf = async (path?: string) => (await get(path)).headers.get('etag') as string;
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const mkSvc = async (name: string) =>
  ((await (await json('POST', '/services', { name, owner_team: 't' })).json()) as { id: number }).id;
const mkIncident = async (service_id: number) =>
  ((await (await json('POST', '/incidents', { service_id, title: 'x', severity: 'SEV1' })).json()) as { id: number }).id;
const events = () =>
  logs.map((a) => {
    try {
      return (JSON.parse(String(a[0])) as { event?: string }).event;
    } catch {
      return undefined;
    }
  });

beforeEach(async () => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    logs.push(a);
  });
  now = new Date(Date.UTC(2026, 5, 10, 12));
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
  svc = await mkSvc('a');
  incident = await mkIncident(svc);
  now = new Date(now.getTime() + 6 * H);
});

describe('GET /public/uptime ETag', () => {
  it('sends a stable weak ETag on 200 with no-store and the same JSON body', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const etag = res.headers.get('etag');
    expect(etag).toMatch(/^W\/"[0-9a-f]+"$/);
    const body = (await res.json()) as { days: number; services: { days: { uptime_percent: number }[] }[] };
    expect(body.days).toBe(90);
    expect(body.services[0]!.days[89]!.uptime_percent).toBe(66.667);
    expect(await etagOf()).toBe(etag);
  });

  it('answers a matching If-None-Match with an empty 304 keeping ETag and no-store', async () => {
    const etag = await etagOf();
    logs = [];
    const res = await get(undefined, { 'If-None-Match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(events()).toContain('public.uptime.not_modified');
    expect(events()).not.toContain('public.uptime');
  });

  it('matches a list containing the tag, *, and the strong form', async () => {
    const etag = await etagOf();
    for (const h of [`W/"x", ${etag}`, '*', etag.slice(2)]) {
      expect((await get(undefined, { 'If-None-Match': h })).status).toBe(304);
    }
  });

  it('answers a stale tag with a full 200', async () => {
    logs = [];
    const res = await get(undefined, { 'If-None-Match': 'W/"stale"' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { services: unknown[] }).services).toHaveLength(1);
    expect(events()).toContain('public.uptime');
    expect(events()).not.toContain('public.uptime.not_modified');
  });

  it('changes the ETag when an incident changes the data', async () => {
    const e1 = await etagOf();
    expect((await json('PATCH', `/incidents/${incident}`, { severity: 'SEV3' })).status).toBe(200);
    const e2 = await etagOf();
    expect(e2).not.toBe(e1);
    expect((await get(undefined, { 'If-None-Match': e1 })).status).toBe(200);
  });

  it('changes the ETag when a maintenance window changes the data', async () => {
    const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
    expect(
      (await json('POST', `/services/${svc}/maintenance`, { title: 'Upgrade', starts_at: at(H), ends_at: at(3 * H) })).status,
    ).toBe(201);
    now = new Date(now.getTime() + 2 * H);
    const e1 = await etagOf();
    db.exec('DELETE FROM maintenance_windows');
    const e2 = await etagOf();
    expect(e2).not.toBe(e1);
    expect((await get(undefined, { 'If-None-Match': e1 })).status).toBe(200);
  });

  it('changes the ETag when the clock moves to the next UTC day', async () => {
    db.exec('DELETE FROM incidents');
    now = new Date(Date.UTC(2026, 5, 10, 23, 59));
    const e1 = await etagOf();
    now = new Date(Date.UTC(2026, 5, 11, 0, 1));
    const e2 = await etagOf();
    expect(e2).not.toBe(e1);
    expect((await get(undefined, { 'If-None-Match': e1 })).status).toBe(200);
  });

  it('gives ?days=7 and the default different ETags that do not cross-match', async () => {
    const e90 = await etagOf();
    const e7 = await etagOf('/public/uptime?days=7');
    expect(e7).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(e7).not.toBe(e90);
    expect((await get('/public/uptime?days=7', { 'If-None-Match': e90 })).status).toBe(200);
    expect((await get(undefined, { 'If-None-Match': e7 })).status).toBe(200);
    expect((await get('/public/uptime?days=7', { 'If-None-Match': e7 })).status).toBe(304);
  });

  it('sends no ETag on a 400, even with If-None-Match: *', async () => {
    const res = await get('/public/uptime?days=0', { 'If-None-Match': '*' });
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
  });

  it('counts a 304 toward the rate limit like a 200', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const limited = createApp(openDb(':memory:'), { now: () => now, rateLimit: { max: 2, windowMs: 60000 } });
    const first = await limited.request('/public/uptime');
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag') as string;
    const second = await limited.request('/public/uptime', { headers: { 'If-None-Match': etag } });
    expect(second.status).toBe(304);
    expect(second.headers.get('ratelimit-remaining')).toBe('0');
    const third = await limited.request('/public/uptime', { headers: { 'If-None-Match': etag } });
    expect(third.status).toBe(429);
  });
});
