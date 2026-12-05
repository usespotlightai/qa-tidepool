import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;

let app: Hono;
let sid: number;

beforeEach(async () => {
  let clock = NOW;
  const db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
  sid = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('a', 'team').lastInsertRowid);
  // Open then resolve an incident so the service has an alert to list.
  const inc = Number(
    db
      .prepare('INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(sid, 't', 'SEV1', 'triggered', new Date(NOW.getTime() - 30 * MIN).toISOString()).lastInsertRowid,
  );
  await app.request(`/services/${sid}/slo`);
  db.prepare('UPDATE incidents SET resolved_at = ?, status = ? WHERE id = ?').run(new Date(NOW.getTime() - 20 * MIN).toISOString(), 'resolved', inc);
  clock = new Date(NOW.getTime() + HOUR);
  await app.request(`/services/${sid}/slo`);
});

describe('GET /services/:id/alerts Cross-Origin-Resource-Policy', () => {
  const CORP = 'cross-origin-resource-policy';

  it('sends same-origin on 200', async () => {
    const res = await app.request(`/services/${sid}/alerts`);
    expect(res.status).toBe(200);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sends same-origin on 304', async () => {
    const etag = (await app.request(`/services/${sid}/alerts`)).headers.get('etag') as string;
    const res = await app.request(`/services/${sid}/alerts`, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('also sends same-origin on 400 and 404', async () => {
    const bad = await app.request(`/services/${sid}/alerts?order=x`);
    expect(bad.status).toBe(400);
    expect(bad.headers.get(CORP)).toBe('same-origin');
    const missing = await app.request('/services/9999/alerts');
    expect(missing.status).toBe(404);
    expect(missing.headers.get(CORP)).toBe('same-origin');
  });
});
