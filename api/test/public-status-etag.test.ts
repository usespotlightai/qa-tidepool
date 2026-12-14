import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const setup = (t = { v: Date.parse('2026-12-01T00:00:00Z') }) => {
  const db = openDb(':memory:');
  const app = createApp(db, { now: () => new Date(t.v) });
  return { db, app, t };
};

const addService = (db: ReturnType<typeof openDb>, name: string) =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'team').lastInsertRowid);

describe('GET /public/status ETag', () => {
  it('sends a weak ETag that ignores generated_at', async () => {
    const { db, app, t } = setup();
    addService(db, 'api');
    const a = await app.request('/public/status');
    expect(a.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    t.v += 60_000;
    const b = await app.request('/public/status');
    expect(b.headers.get('etag')).toBe(a.headers.get('etag'));
    expect((await b.json()).generated_at).not.toBe((await a.json()).generated_at);
  });

  it('answers a matching If-None-Match with a bodiless 304 keeping the headers', async () => {
    const { db, app } = setup();
    addService(db, 'api');
    const etag = (await app.request('/public/status')).headers.get('etag')!;
    for (const inm of [etag, '*', `"x", ${etag}`, etag.slice(2)]) {
      const res = await app.request('/public/status', { headers: { 'If-None-Match': inm } });
      expect(res.status).toBe(304);
      expect(await res.text()).toBe('');
      expect(res.headers.get('etag')).toBe(etag);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    }
  });

  it('answers a mismatch with the full 200', async () => {
    const { db, app } = setup();
    addService(db, 'api');
    const res = await app.request('/public/status', { headers: { 'If-None-Match': 'W/"nope"' } });
    expect(res.status).toBe(200);
    expect((await res.json()).services).toHaveLength(1);
  });

  it('changes the ETag when a service status changes', async () => {
    const { db, app } = setup();
    const id = addService(db, 'api');
    const before = (await app.request('/public/status')).headers.get('etag');
    db.prepare("INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, 't', 'SEV1', 'triggered', '2026-11-30T00:00:00Z')").run(id);
    const res = await app.request('/public/status', { headers: { 'If-None-Match': before! } });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(before);
  });

  it('keeps a separate ETag per service_id filter', async () => {
    const { db, app } = setup();
    const a = addService(db, 'a');
    addService(db, 'b');
    const all = (await app.request('/public/status')).headers.get('etag');
    const one = await app.request(`/public/status?service_id=${a}`);
    expect(one.headers.get('etag')).not.toBe(all);
    const cond = await app.request(`/public/status?service_id=${a}`, { headers: { 'If-None-Match': one.headers.get('etag')! } });
    expect(cond.status).toBe(304);
  });

  it('gives a 400 no ETag and never a 304', async () => {
    const { app } = setup();
    const res = await app.request('/public/status?service_id=0', { headers: { 'If-None-Match': '*' } });
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
  });
});
