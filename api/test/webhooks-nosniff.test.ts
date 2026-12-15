import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z'), secretKey: TEST_KEY });
});

const create = () =>
  app.request('/webhooks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/hook', event_types: ['incident.created'] }),
  });

describe('GET /webhooks X-Content-Type-Options', () => {
  it('sends nosniff on an empty list', async () => {
    const res = await app.request('/webhooks');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a non-empty list', async () => {
    await create();
    const res = await app.request('/webhooks');
    expect(((await res.json()) as unknown[]).length).toBe(1);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on an invalid query', async () => {
    const res = await app.request('/webhooks?paused=maybe');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('GET /webhooks/:id X-Content-Type-Options', () => {
  it('sends nosniff on a 200', async () => {
    const { id } = (await (await create()).json()) as { id: number };
    const res = await app.request(`/webhooks/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 404', async () => {
    const res = await app.request('/webhooks/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a non-numeric id', async () => {
    const res = await app.request('/webhooks/abc');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('POST /webhooks', () => {
  it('does not gain nosniff', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    expect(res.headers.get('x-content-type-options')).toBeNull();
  });
});
