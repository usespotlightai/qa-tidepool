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
  path = `/services/${id}/slo`;
});

describe('GET /services/:id/slo X-Content-Type-Options', () => {
  it('sends nosniff on a 200', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each(['/services/99999/slo', '/services/abc/slo'])('sends nosniff on a 404 for %s', async (p) => {
    const res = await app.request(p);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('is not sent on POST', async () => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.headers.get('x-content-type-options')).toBeNull();
  });
});
