import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

const get = (path: string, headers?: Record<string, string>) => app.request(path, { headers });

beforeAll(async () => {
  app = createApp(openDb(':memory:'));
  const res = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'platform' }),
  });
  sid = ((await res.json()) as { id: number }).id;
});

describe('GET /services Cache-Control', () => {
  it('is no-store on 200 and keeps the ETag', async () => {
    const res = await get('/services');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('etag')).toMatch(/^W\//);
  });

  it('is no-store on 304 with the same ETag', async () => {
    const etag = (await get('/services')).headers.get('etag')!;
    const res = await get('/services', { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('etag')).toBe(etag);
  });

  it.each(['/services?limit=0', '/services?sort=bogus', '/services?owner_team=%20'])('is no-store on 400 for %s', async (path) => {
    const res = await get(path);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on GET /services/:id', async () => {
    const res = await get(`/services/${sid}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is not set on POST /services', async () => {
    const res = await app.request('/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'billing', owner_team: 'platform' }),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
