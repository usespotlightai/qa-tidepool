import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let path: string;

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const created = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'platform' }),
  });
  const { id } = (await created.json()) as { id: number };
  path = `/services/${id}/maintenance`;
});

describe('GET /services/:id/maintenance Cross-Origin-Resource-Policy', () => {
  it('sends same-origin on a 200', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on a 304', async () => {
    const etag = (await app.request(path)).headers.get('etag') as string;
    const res = await app.request(path, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it.each([
    ['an invalid value', 'limit=0'],
    ['a repeated parameter', 'limit=1&limit=2'],
  ])('sends same-origin on a 400 for %s', async (_name, query) => {
    const res = await app.request(`${path}?${query}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on a 404', async () => {
    const res = await app.request('/services/99999/maintenance');
    expect(res.status).toBe(404);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('is not sent on POST', async () => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.headers.get('cross-origin-resource-policy')).toBeNull();
  });
});
