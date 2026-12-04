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

const get = (id?: string, path = `/webhooks/${sub}/deliveries`) =>
  app.request(path, id === undefined ? {} : { headers: { 'x-request-id': id } });

describe('GET /webhooks/:id/deliveries X-Request-Id', () => {
  it('sends none without the header', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes a valid id', async () => {
    const res = await get('req-abc 123');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await get('a'.repeat(128))).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await get('a'.repeat(129))).headers.has('x-request-id')).toBe(false);
  });

  it.each([['empty', ''], ['DEL', 'ab\x7fcd'], ['non-ASCII', 'café']])('does not echo %s', async (_n, id) => {
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 304', async () => {
    const first = await get();
    const res = await app.request(`/webhooks/${sub}/deliveries`, {
      headers: { 'if-none-match': first.headers.get('etag') as string, 'x-request-id': 'abc' },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('echoes on a 400 and omits an invalid id', async () => {
    const path = `/webhooks/${sub}/deliveries?limit=0`;
    const ok = await get('abc', path);
    expect(ok.status).toBe(400);
    expect(ok.headers.get('x-request-id')).toBe('abc');
    const bad = await get('ab\x7fcd', path);
    expect(bad.status).toBe(400);
    expect(bad.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 404', async () => {
    const res = await get('abc', '/webhooks/9999/deliveries');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });
});
