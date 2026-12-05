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

describe('GET /services/:id/maintenance Content-Language', () => {
  it('sends Content-Language: en on 200', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sends Content-Language: en on 304', async () => {
    const etag = (await app.request(path)).headers.get('etag') as string;
    const res = await app.request(path, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('omits Content-Language on 404', async () => {
    const res = await app.request('/services/99999/maintenance');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('omits Content-Language on 400', async () => {
    const res = await app.request(`${path}?limit=bogus`);
    expect(res.status).toBe(400);
    expect(res.headers.get('content-language')).toBeNull();
  });
});
