import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

const get = (path: string) => app.request(path);

beforeAll(async () => {
  app = createApp(openDb(':memory:'));
  const res = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'platform' }),
  });
  sid = ((await res.json()) as { id: number }).id;
});

describe('GET /services Referrer-Policy', () => {
  it('is no-referrer on 200', async () => {
    const res = await get('/services');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is no-referrer on 400 for a bad sort', async () => {
    const res = await get('/services?sort=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is no-referrer on 400 for a blank owner_team', async () => {
    const res = await get('/services?owner_team=%20');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('is not set on GET /services/:id', async () => {
    const res = await get(`/services/${sid}`);
    expect(res.status).toBe(200);
    expect(res.headers.has('referrer-policy')).toBe(false);
  });
});
