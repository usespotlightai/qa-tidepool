import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const post = (path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('GET /maintenance/:id X-Content-Type-Options', () => {
  it('sends nosniff on a 200', async () => {
    const svc = (await (await post('/services', { name: 'api', owner_team: 't' })).json()) as { id: number };
    const start = Date.now() + 3_600_000;
    const created = await post(`/services/${svc.id}/maintenance`, {
      title: 'Upgrade',
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + 3_600_000).toISOString(),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const res = await app.request(`/maintenance/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 404 for an unknown id', async () => {
    const res = await app.request('/maintenance/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff for a non-numeric id', async () => {
    const res = await app.request('/maintenance/abc');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
