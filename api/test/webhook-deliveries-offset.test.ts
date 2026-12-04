import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let sub: number;
const ids: number[] = [];

const get = (qs: string) => app.request(`/webhooks/${sub}/deliveries${qs}`);
const idsOf = async (qs: string) => ((await (await get(qs)).json()) as { id: number }[]).map((i) => i.id);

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
  ids.length = 0;
  for (let n = 0; n < 5; n++) {
    ids.push(
      Number(
        db
          .prepare(
            `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
             VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
          )
          .run(ev, sub, T0, T0).lastInsertRowid,
      ),
    );
  }
});
afterEach(() => vi.restoreAllMocks());

describe('GET /webhooks/:id/deliveries ?offset=', () => {
  it('offset=0 equals no offset', async () => {
    expect(await idsOf('?offset=0')).toEqual(await idsOf(''));
    expect(await idsOf('')).toEqual([...ids].reverse());
  });

  it('offset=1 skips the newest, and the oldest with order=asc', async () => {
    expect(await idsOf('?offset=1')).toEqual([ids[3], ids[2], ids[1], ids[0]]);
    expect(await idsOf('?offset=1&order=asc')).toEqual([ids[1], ids[2], ids[3], ids[4]]);
  });

  it('offset=10000 gives an empty list with the full X-Total-Count', async () => {
    const res = await get('?offset=10000');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('5');
  });

  it.each(['10001', '-1', 'abc', '1.5', ''])('rejects offset=%s with a 400 naming the bounds', async (v) => {
    const res = await get(`?offset=${v}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    const issue = body.issues.find((i) => i.path[0] === 'offset');
    expect(issue?.message).toContain('0');
    expect(issue?.message).toContain('10000');
  });

  it('applies after before and ordering, before limit', async () => {
    expect(await idsOf(`?before=${ids[3]}&offset=1`)).toEqual([ids[1], ids[0]]);
    expect(await idsOf('?offset=1&limit=2')).toEqual([ids[3], ids[2]]);
  });

  it('leaves X-Total-Count unchanged', async () => {
    expect((await get('?offset=2')).headers.get('x-total-count')).toBe('5');
  });

  it('still answers 304 on a matching ETag', async () => {
    const etag = (await get('?offset=1')).headers.get('etag') ?? '';
    const res = await app.request(`/webhooks/${sub}/deliveries?offset=1`, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
  });
});
