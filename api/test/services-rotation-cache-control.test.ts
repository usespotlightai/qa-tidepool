import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2025-01-09T12:00:00Z') });
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = async () => {
  const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  return ((await res.json()) as { id: number }).id;
};

const rotation = (start_date: string) => ({
  people: [{ name: 'A', email: 'a@x.io' }],
  handover_weekday: 'monday',
  start_date,
});

describe.each(['rotation', 'on-call'])('GET /services/:id/%s Cache-Control', (leaf) => {
  it('sends no-store on a 200', async () => {
    const id = await create();
    expect((await send('PUT', `/services/${id}/rotation`, rotation('2025-01-06'))).status).toBe(200);
    const res = await send('GET', `/services/${id}/${leaf}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 for an unknown service', async () => {
    const res = await send('GET', `/services/999/${leaf}`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 for a service with no rotation', async () => {
    const id = await create();
    const res = await send('GET', `/services/${id}/${leaf}`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /services/:id/on-call before the rotation starts', () => {
  it('sends no-store on the 404', async () => {
    const id = await create();
    await send('PUT', `/services/${id}/rotation`, rotation('2025-02-03'));
    const res = await send('GET', `/services/${id}/on-call`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('PUT /services/:id/rotation', () => {
  it('does not send Cache-Control', async () => {
    const id = await create();
    const res = await send('PUT', `/services/${id}/rotation`, rotation('2025-01-06'));
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
