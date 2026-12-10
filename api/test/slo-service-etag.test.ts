import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let clock: Date;

beforeEach(() => {
  clock = new Date('2026-06-01T12:00:00Z');
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
const etagOf = async () => (await get('/services/1/slo')).headers.get('etag') as string;
const openIncident = () =>
  db
    .prepare('INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(1, 'down', 'SEV1', 'triggered', '2026-06-01T11:00:00.000Z');

describe('GET /services/:id/slo ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await get('/services/1/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers a matching If-None-Match with an empty 304 that keeps the security headers', async () => {
    const etag = await etagOf();
    const res = await get('/services/1/slo', { 'If-None-Match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('matches strong form, lists and *; a different tag gets 200', async () => {
    const etag = await etagOf();
    for (const h of [etag.slice(2), `"nope", ${etag}`, '*']) {
      expect((await get('/services/1/slo', { 'If-None-Match': h })).status).toBe(304);
    }
    expect((await get('/services/1/slo', { 'If-None-Match': 'W/"nope"' })).status).toBe(200);
  });

  it('changes the ETag when an incident opens and as time passes while it is open', async () => {
    const before = await etagOf();
    openIncident();
    const open = await etagOf();
    expect(open).not.toBe(before);
    clock = new Date('2026-06-01T12:01:00Z');
    expect(await etagOf()).not.toBe(open);
  });

  it('still evaluates budget alerts on a request that could be answered with 304', async () => {
    const stale = await etagOf();
    openIncident();
    const res = await get('/services/1/slo', { 'If-None-Match': stale });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { alert: unknown }).alert).not.toBeNull();
  });

  it('answers 404 with no ETag for unknown and non-numeric ids, even with If-None-Match: *', async () => {
    for (const id of ['99', 'abc']) {
      const res = await get(`/services/${id}/slo`, { 'If-None-Match': '*' });
      expect(res.status).toBe(404);
      expect(res.headers.get('etag')).toBeNull();
    }
  });

  it('HEAD carries the same ETag as GET', async () => {
    const head = await app.request('/services/1/slo', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('etag')).toBe(await etagOf());
  });
});
