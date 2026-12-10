import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let sub: number;
let delivery: number;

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
  const event = Number(
    db
      .prepare("INSERT INTO webhook_events (type, service_id, payload, created_at) VALUES ('incident.created', NULL, '{}', ?)")
      .run(T0).lastInsertRowid,
  );
  delivery = Number(
    db
      .prepare(
        `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
      )
      .run(event, sub, T0, T0).lastInsertRowid,
  );
});

describe('GET /webhooks/:id/deliveries/:deliveryId Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries/${delivery}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    ['an unknown delivery', () => `/webhooks/${sub}/deliveries/${delivery + 999}`],
    ['an unknown webhook', () => `/webhooks/${sub + 999}/deliveries/${delivery}`],
    ['a non-numeric delivery id', () => `/webhooks/${sub}/deliveries/abc`],
  ])('sends no-store on a 404 for %s', async (_name, path) => {
    const res = await app.request(path());
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
