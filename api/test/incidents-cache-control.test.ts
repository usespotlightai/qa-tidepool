import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

describe('GET /incidents Cache-Control', () => {
  it('sends no-store on the bare list', async () => {
    const res = await app.request('/incidents');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a paged list', async () => {
    const res = await app.request('/incidents?paged=true&limit=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a validation error', async () => {
    const res = await app.request('/incidents?paged=true&limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /incidents/:id Cache-Control', () => {
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('sends no-store on an existing incident', async () => {
    const svc = (await (await post('/services', { name: 'checkout', owner_team: 'payments' })).json()) as { id: number };
    const inc = (await (await post('/incidents', { service_id: svc.id, title: 't', severity: 'SEV1' })).json()) as { id: number };
    const res = await app.request(`/incidents/${inc.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on an unknown id', async () => {
    const res = await app.request('/incidents/9999');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a non-numeric id', async () => {
    const res = await app.request('/incidents/abc');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
