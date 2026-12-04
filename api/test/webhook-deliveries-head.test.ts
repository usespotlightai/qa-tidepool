import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let sub: number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY, now: () => new Date('2026-06-01T13:00:00.000Z') });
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
  db.prepare(
    `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
  ).run(event, sub, T0, T0);
});
afterEach(() => vi.restoreAllMocks());

const compared = ['content-type', 'etag', 'x-total-count', 'x-content-type-options', 'cache-control', 'vary'];

async function expectHeadLikeGet(path: string, status: number, headers?: Record<string, string>) {
  const get = await app.request(path, { headers });
  const head = await app.request(path, { method: 'HEAD', headers });
  expect(get.status).toBe(status);
  expect(head.status).toBe(status);
  for (const name of compared) {
    expect(head.headers.get(name)).toBe(get.headers.get(name));
  }
  expect(await head.text()).toBe('');
  return { get, head };
}

describe('HEAD /webhooks/:id/deliveries', () => {
  it('answers 200 like GET with no body', async () => {
    const { get, head } = await expectHeadLikeGet(`/webhooks/${sub}/deliveries`, 200);
    expect(head.headers.get('etag')).toBeTruthy();
    expect(head.headers.get('x-total-count')).toBe('1');
    expect((await get.text()).length).toBeGreaterThan(0);
  });

  it('answers 404 for an unknown webhook like GET with no body', async () => {
    await expectHeadLikeGet('/webhooks/9999/deliveries', 404);
  });

  it('answers a validation error like GET with no body', async () => {
    await expectHeadLikeGet(`/webhooks/${sub}/deliveries?limit=0`, 400);
  });

  it('answers a matching If-None-Match with 304 like GET', async () => {
    const first = await app.request(`/webhooks/${sub}/deliveries`);
    await expectHeadLikeGet(`/webhooks/${sub}/deliveries`, 304, {
      'if-none-match': first.headers.get('etag') as string,
    });
  });
});
