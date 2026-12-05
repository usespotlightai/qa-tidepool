import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-30T12:00:00.000Z') });
  sid = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('a', 'team').lastInsertRowid);
});

describe('GET /slo Cross-Origin-Resource-Policy', () => {
  const CORP = 'cross-origin-resource-policy';

  it('sends same-origin on 200', async () => {
    const res = await app.request('/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sends same-origin on 304', async () => {
    const etag = (await app.request('/slo')).headers.get('etag') as string;
    const res = await app.request('/slo', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('also sends same-origin on 400', async () => {
    const res = await app.request('/slo?order=x');
    expect(res.status).toBe(400);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('leaves /services/:id/slo unchanged', async () => {
    const res = await app.request(`/services/${sid}/slo`);
    expect(res.status).toBe(200);
    expect(res.headers.get(CORP)).toBeNull();
  });
});
