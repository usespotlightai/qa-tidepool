import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let sub: number;
let infoSpy: ReturnType<typeof vi.spyOn>;

const listLines = (): string[] =>
  infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('webhook.deliveries_list '));

const expectOneMsLine = (): void => {
  const lines = listLines();
  expect(lines).toHaveLength(1);
  const match = / ms=(\d+)$/.exec(lines[0] as string);
  expect(match).not.toBeNull();
  expect(Number.isInteger(Number(match?.[1]))).toBe(true);
};

beforeEach(() => {
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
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
    db
      .prepare("INSERT INTO webhook_events (type, service_id, payload, created_at) VALUES ('incident.created', NULL, '{}', ?)")
      .run(T0).lastInsertRowid,
  );
  for (let i = 0; i < 3; i++) {
    db.prepare(
      `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
    ).run(ev, sub, T0, T0);
  }
});
afterEach(() => vi.restoreAllMocks());

describe('GET /webhooks/:id/deliveries ms', () => {
  it('logs one line ending in an integer ms on 200', async () => {
    expect((await app.request(`/webhooks/${sub}/deliveries`)).status).toBe(200);
    expectOneMsLine();
  });

  it('logs ms with limit=2', async () => {
    expect((await app.request(`/webhooks/${sub}/deliveries?limit=2`)).status).toBe(200);
    expectOneMsLine();
  });
});
