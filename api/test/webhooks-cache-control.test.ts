import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z'), secretKey: TEST_KEY });
});

describe('GET /webhooks Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await app.request('/webhooks');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on an invalid query', async () => {
    const res = await app.request('/webhooks?paused=maybe');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a non-empty list', async () => {
    const created = await app.request('/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/hook', event_types: ['incident.created'] }),
    });
    expect(created.status).toBe(201);
    const res = await app.request('/webhooks?paused=false');
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(1);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /webhooks/:id Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const created = await app.request('/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/hook', event_types: ['incident.created'] }),
    });
    const { id } = (await created.json()) as { id: number };
    const res = await app.request(`/webhooks/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404', async () => {
    const res = await app.request('/webhooks/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a non-numeric id', async () => {
    const res = await app.request('/webhooks/abc');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
