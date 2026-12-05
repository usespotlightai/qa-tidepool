import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let sub: number;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T13:00:00.000Z') });
  sub = Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
      )
      .run(T0, T0).lastInsertRowid,
  );
});

describe('GET /webhooks/:id/deliveries Cross-Origin-Resource-Policy', () => {
  it('sends same-origin on a 200', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on a 304', async () => {
    const first = await app.request(`/webhooks/${sub}/deliveries`);
    const res = await app.request(`/webhooks/${sub}/deliveries`, {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it.each([
    ['an invalid value', 'limit=0'],
    ['a repeated parameter', 'limit=1&limit=2'],
  ])('sends same-origin on a 400 for %s', async (_name, query) => {
    const res = await app.request(`/webhooks/${sub}/deliveries?${query}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on a 404', async () => {
    const res = await app.request(`/webhooks/${sub + 999}/deliveries`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });
});
