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

describe('GET /services/:id Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const id = await create();
    const res = await send('GET', `/services/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 for an unknown service', async () => {
    const res = await send('GET', '/services/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 for a non-numeric id', async () => {
    const res = await send('GET', '/services/abc');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('PATCH /services/:id', () => {
  it('does not send Cache-Control', async () => {
    const id = await create();
    const res = await send('PATCH', `/services/${id}`, { name: 'checkout-service' });
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
