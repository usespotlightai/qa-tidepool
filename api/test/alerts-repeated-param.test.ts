import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-01-01T00:00:00Z') });
  sid = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform').lastInsertRowid);
});

describe('GET /services/:id/alerts repeated query parameter', () => {
  it('accepts a single parameter', async () => {
    const res = await app.request(`/services/${sid}/alerts?order=asc`);
    expect(res.status).toBe(200);
  });

  it.each([
    ['order', 'order=asc&order=desc'],
    ['limit', 'limit=1&limit=2'],
    ['offset', 'offset=0&offset=1'],
    ['since', 'since=2026-01-01T00:00:00Z&since=2026-01-02T00:00:00Z'],
    ['foo', 'foo=1&foo=2'],
  ])('rejects repeated %s with 400 naming it', async (name, qs) => {
    const res = await app.request(`/services/${sid}/alerts?${qs}`, { headers: { 'x-request-id': 'req-1' } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(body.issues[0]!.path).toEqual([name]);
    expect(body.issues[0]!.message).toContain('must not be repeated');
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('answers 400, not 404, for a repeated parameter on an unknown service', async () => {
    const res = await app.request('/services/999999/alerts?limit=1&limit=2');
    expect(res.status).toBe(400);
  });

  it('answers HEAD with 400 and no body', async () => {
    const res = await app.request(`/services/${sid}/alerts?limit=1&limit=2`, { method: 'HEAD' });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('');
  });
});
