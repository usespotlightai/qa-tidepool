import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const HOUR = 3_600_000;
const at = (h: number): string => new Date(Date.UTC(2026, 5, 1, 12) + h * HOUR).toISOString();
let now: Date;
let app: Hono;
let id: number;

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => app.request(path, { method, headers });
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const etagOf = async () => (await get(`/maintenance/${id}`)).headers.get('etag') as string;

beforeEach(async () => {
  now = new Date(at(0));
  app = createApp(openDb(':memory:'), { now: () => now });
  const svc = (await (await json('POST', '/services', { name: 'a', owner_team: 't' })).json()) as { id: number };
  const w = await json('POST', `/services/${svc.id}/maintenance`, { title: 'Upgrade', starts_at: at(1), ends_at: at(2) });
  id = ((await w.json()) as { id: number }).id;
});

describe('GET /maintenance/:id ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await get(`/maintenance/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers a matching If-None-Match with an empty 304 that keeps the other headers', async () => {
    const etag = await etagOf();
    const res = await get(`/maintenance/${id}`, { 'If-None-Match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('matches strong form, lists and *', async () => {
    const etag = await etagOf();
    for (const h of [etag.slice(2), `"nope", ${etag}`, '*']) {
      expect((await get(`/maintenance/${id}`, { 'If-None-Match': h })).status).toBe(304);
    }
  });

  it('answers 200 for a non-matching tag', async () => {
    const res = await get(`/maintenance/${id}`, { 'If-None-Match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect((await res.json() as { id: number }).id).toBe(id);
  });

  it('changes the tag after PATCH and after cancel', async () => {
    const t0 = await etagOf();
    await json('PATCH', `/maintenance/${id}`, { title: 'Other' });
    const t1 = await etagOf();
    expect(t1).not.toBe(t0);
    await json('POST', `/maintenance/${id}/cancel`);
    expect(await etagOf()).not.toBe(t1);
  });

  it('changes the tag when the clock crosses start and end, with no write', async () => {
    const scheduled = await etagOf();
    now = new Date(at(1.5));
    const active = await etagOf();
    expect(active).not.toBe(scheduled);
    now = new Date(at(3));
    expect(await etagOf()).not.toBe(active);
    expect((await get(`/maintenance/${id}`, { 'If-None-Match': scheduled })).status).toBe(200);
  });

  it('sends no ETag on 404 and ignores If-None-Match', async () => {
    for (const p of ['/maintenance/9999', '/maintenance/abc']) {
      const res = await get(p, { 'If-None-Match': '*' });
      expect(res.status).toBe(404);
      expect(res.headers.get('etag')).toBeNull();
    }
  });

  it('HEAD returns the same status and headers', async () => {
    const etag = await etagOf();
    const res = await get(`/maintenance/${id}`, { 'If-None-Match': etag }, 'HEAD');
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(etag);
    const ok = await get(`/maintenance/${id}`, {}, 'HEAD');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('etag')).toBe(etag);
  });
});
