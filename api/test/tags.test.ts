import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';

let app: Hono;
let db: Db;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const open = async (title = 'x'): Promise<number> => {
  const res = await send('POST', '/incidents', { service_id: serviceId, title, severity: 'SEV4', responder: 'sam' });
  return ((await res.json()) as IncidentRow).id;
};
const put = (id: number, tags: string[]) => send('PUT', `/incidents/${id}/tags`, { tags });
const list = async () => (await app.request('/tags')).json();

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-01-01T00:00:00Z') });
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await s.json()) as { id: number }).id;
});

describe('GET /tags', () => {
  it('is empty without tags', async () => {
    const res = await app.request('/tags');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('counts incidents per tag, sorted by tag', async () => {
    const a = await open();
    const b = await open();
    await put(a, ['web', 'db']);
    await put(b, ['db', 'vendor:stripe']);
    expect(await list()).toEqual([
      { tag: 'db', count: 2 },
      { tag: 'vendor:stripe', count: 1 },
      { tag: 'web', count: 1 },
    ]);
  });

  it('follows replaced and cleared tags', async () => {
    const a = await open();
    await put(a, ['db', 'web']);
    await put(a, ['web']);
    expect(await list()).toEqual([{ tag: 'web', count: 1 }]);
    await put(a, []);
    expect(await list()).toEqual([]);
  });

  it('counts resolved incidents', async () => {
    const a = await open();
    await put(a, ['db']);
    expect((await send('POST', `/incidents/${a}/resolve`)).status).toBe(200);
    expect(await list()).toEqual([{ tag: 'db', count: 1 }]);
  });

  it('drops the tags of a deleted incident', async () => {
    const a = await open();
    const b = await open();
    await put(a, ['db']);
    await put(b, ['db', 'web']);
    db.prepare('DELETE FROM incident_timeline WHERE incident_id = ?').run(b);
    db.prepare('DELETE FROM incident_escalations WHERE incident_id = ?').run(b);
    db.prepare('DELETE FROM incidents WHERE id = ?').run(b);
    expect(await list()).toEqual([{ tag: 'db', count: 1 }]);
  });

  it('sets the list headers and echoes the request id', async () => {
    const res = await app.request('/tags', { headers: { 'x-request-id': 'req-1' } });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('vary')).toContain('Accept-Encoding');
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(res.headers.get('etag')).toBeNull();
  });
});
