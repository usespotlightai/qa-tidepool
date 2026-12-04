import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let sub: number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T13:00:00.000Z') });
  sub = Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
      )
      .run(T0, T0).lastInsertRowid,
  );
  const ev = Number(
    db.prepare("INSERT INTO webhook_events (type, service_id, payload, created_at) VALUES ('incident.created', NULL, '{}', ?)").run(T0)
      .lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
  ).run(ev, sub, T0, T0);
});
afterEach(() => vi.restoreAllMocks());

describe('GET /webhooks/:id/deliveries Content-Language', () => {
  it('sends en on the list', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sends en on a filtered list', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries?status=pending`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sends en on an empty list', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries?status=succeeded`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sends en on a 304', async () => {
    const first = await app.request(`/webhooks/${sub}/deliveries`);
    const res = await app.request(`/webhooks/${sub}/deliveries`, {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('does not send it on a validation error', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries?limit=0`);
    expect(res.status).toBe(400);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('does not send it on a 404 for unknown webhook id', async () => {
    const res = await app.request(`/webhooks/999/deliveries`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('does not send it on the detail GET route', async () => {
    const list = await app.request(`/webhooks/${sub}/deliveries`);
    const deliveries = (await list.json()) as { id: number }[];
    expect(deliveries.length).toBeGreaterThan(0);
    const delivery = deliveries[0]!;
    const res = await app.request(`/webhooks/${sub}/deliveries/${delivery.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBeNull();
  });
});
