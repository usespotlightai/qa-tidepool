import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let incidentId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const i = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV2' });
  incidentId = ((await i.json()) as { id: number }).id;
});

describe('GET /incidents/:id/public-updates nosniff', () => {
  const url = (id: number | string = incidentId) => `/incidents/${id}/public-updates`;

  it('sets X-Content-Type-Options on the list', async () => {
    const res = await app.request(url());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on a validation 400', async () => {
    const res = await app.request(`${url()}?limit=0`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on a 404', async () => {
    const res = await app.request(url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on a 304', async () => {
    const first = await app.request(url());
    const tag = first.headers.get('etag');
    expect(tag).not.toBeNull();
    const res = await app.request(url(), { headers: { 'if-none-match': tag as string } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
