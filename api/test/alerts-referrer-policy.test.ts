import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });

beforeAll(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const res = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'platform' }),
  });
  sid = ((await res.json()) as { id: number }).id;
});

describe('GET /services/:id/alerts Referrer-Policy', () => {
  it('is no-referrer on 200', async () => {
    const res = await get(`/services/${sid}/alerts`);
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is no-referrer on 304', async () => {
    const etag = (await get(`/services/${sid}/alerts`)).headers.get('etag') as string;
    const res = await get(`/services/${sid}/alerts`, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is no-referrer on 400', async () => {
    const res = await get(`/services/${sid}/alerts?order=bogus`);
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is no-referrer on 404', async () => {
    const res = await get('/services/999/alerts');
    expect(res.status).toBe(404);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is not set on GET /services/:id/slo', async () => {
    const res = await get(`/services/${sid}/slo`);
    expect(res.headers.has('referrer-policy')).toBe(false);
  });
});
