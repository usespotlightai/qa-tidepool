import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let sub: number;
let infoSpy: ReturnType<typeof vi.spyOn>;

const addSub = (): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
      )
      .run(T0, T0).lastInsertRowid,
  );
const addDeliveries = (n: number): void => {
  const ev = Number(
    db
      .prepare("INSERT INTO webhook_events (type, service_id, payload, created_at) VALUES ('incident.created', NULL, '{}', ?)")
      .run(T0).lastInsertRowid,
  );
  for (let i = 0; i < n; i++) {
    db.prepare(
      `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
    ).run(ev, sub, T0, T0);
  }
};
const listCalls = (): string[] =>
  infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('webhook.deliveries_list '));

beforeEach(() => {
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T13:00:00.000Z') });
  sub = addSub();
});
afterEach(() => vi.restoreAllMocks());

describe('GET /webhooks/:id/deliveries log count', () => {
  it('logs count=0 total=0 for an empty list', async () => {
    const res = await app.request(`/webhooks/${sub}/deliveries`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    const calls = listCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(new RegExp(`webhook_id=${sub} count=0 total=0 ms=\\d+$`));
  });

  it('logs count=3 total=3 for a non-empty list', async () => {
    addDeliveries(3);
    const res = await app.request(`/webhooks/${sub}/deliveries`);
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(3);
    const calls = listCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/ count=3 total=3 ms=\d+$/);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    addDeliveries(3);
    await app.request(`/webhooks/${sub}/deliveries?limit=2`);
    expect(listCalls()[0]).toMatch(/ count=2 total=3 ms=\d+$/);
  });

  it('logs nothing on 304 or 404', async () => {
    addDeliveries(1);
    const first = await app.request(`/webhooks/${sub}/deliveries`);
    infoSpy.mockClear();
    const res = await app.request(`/webhooks/${sub}/deliveries`, { headers: { 'if-none-match': first.headers.get('etag')! } });
    expect(res.status).toBe(304);
    expect((await app.request('/webhooks/9999/deliveries')).status).toBe(404);
    expect(listCalls()).toHaveLength(0);
  });
});
