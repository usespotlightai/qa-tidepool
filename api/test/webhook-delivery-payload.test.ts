import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let sub: number;

const seed = (payload: string, subId = sub) => {
  const ev = Number(
    db
      .prepare('INSERT INTO webhook_events (type, payload, created_at) VALUES (?, ?, ?)')
      .run('incident.created', payload, T0).lastInsertRowid,
  );
  return Number(
    db
      .prepare(
        `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, created_at, updated_at)
         VALUES (?, ?, 'failed', 1, ?, ?)`,
      )
      .run(ev, subId, T0, T0).lastInsertRowid,
  );
};

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T13:00:00.000Z') });
  const mk = () =>
    Number(
      db
        .prepare(
          `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
           VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );
  sub = mk();
});

describe('delivery event payload', () => {
  it('single GET returns the parsed payload', async () => {
    const payload = { incident: { id: 7, title: 'db down' } };
    const d = seed(JSON.stringify(payload));
    const res = await app.request(`/webhooks/${sub}/deliveries/${d}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { event: Record<string, unknown> };
    expect(body.event.payload).toEqual(payload);
    expect(body.event.type).toBe('incident.created');
  });

  it('list items carry no payload', async () => {
    seed('{"a":1}');
    const items = (await (await app.request(`/webhooks/${sub}/deliveries`)).json()) as { event: object }[];
    expect(items).toHaveLength(1);
    expect('payload' in items[0]!.event).toBe(false);
  });

  it('redeliver carries no payload', async () => {
    const d = seed('{"a":1}');
    const res = await app.request(`/webhooks/${sub}/deliveries/${d}/redeliver`, { method: 'POST' });
    expect([200, 201]).toContain(res.status);
    const body = (await res.json()) as { event: object };
    expect('payload' in body.event).toBe(false);
  });

  it('keeps the 404s', async () => {
    const d = seed('{"a":1}');
    expect((await app.request(`/webhooks/999/deliveries/${d}`)).status).toBe(404);
    const other = Number(
      db
        .prepare(
          `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
           VALUES ('https://example.com/o', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );
    expect((await app.request(`/webhooks/${other}/deliveries/${d}`)).status).toBe(404);
  });

  it('returns the raw string for a non-JSON payload', async () => {
    const d = seed('not json');
    const res = await app.request(`/webhooks/${sub}/deliveries/${d}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { event: { payload: unknown } }).event.payload).toBe('not json');
  });
});
