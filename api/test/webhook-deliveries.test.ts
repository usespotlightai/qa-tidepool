import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { startWebhookWorker } from '../src/webhook-worker.js';

type Attempt = { attempt: number; succeeded: boolean } & Record<string, unknown>;
type Item = {
  id: number;
  event_id: number;
  subscription_id: number;
  status: string;
  attempt_count: number;
  next_attempt_at: string | null;
  event: { id: number; type: string; created_at: string };
  attempts: Attempt[];
} & Record<string, unknown>;

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let now: Date;
let sub: number;
let other: number;

const call = (method: string, path: string) => app.request(path, { method });
const getJson = async <T>(path: string): Promise<T> => (await call('GET', path)).json() as Promise<T>;
const addSub = (): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
      )
      .run(T0, T0).lastInsertRowid,
  );
const addEvent = (type: string, createdAt = T0): number =>
  Number(
    db
      .prepare("INSERT INTO webhook_events (type, service_id, payload, created_at) VALUES (?, NULL, '{\"secret_payload\":1}', ?)")
      .run(type, createdAt).lastInsertRowid,
  );
const addDelivery = (eventId: number, subId: number, status = 'pending'): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(eventId, subId, status, T0, T0).lastInsertRowid,
  );
const addAttempt = (deliveryId: number, attempt: number, ok: boolean): void => {
  db.prepare(
    'INSERT INTO webhook_attempts (delivery_id, attempt, started_at, duration_ms, status_code, error, succeeded) VALUES (?, ?, ?, 5, ?, ?, ?)',
  ).run(deliveryId, attempt, T0, ok ? 200 : 500, ok ? null : 'http 500', ok ? 1 : 0);
};
const count = (): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as { n: number }).n;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  now = new Date('2026-06-01T13:00:00.000Z');
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
  sub = addSub();
  other = addSub();
});
afterEach(() => vi.restoreAllMocks());

describe('GET /webhooks/:id/deliveries', () => {
  it('lists newest first with event and attempts oldest first, without secrets or payloads', async () => {
    const e1 = addEvent('incident.created');
    const e2 = addEvent('budget.alert', '2026-06-01T12:30:00.000Z');
    const d1 = addDelivery(e1, sub, 'failed');
    const d2 = addDelivery(e2, sub, 'succeeded');
    addAttempt(d1, 2, true);
    addAttempt(d1, 1, false);
    addDelivery(e1, other);
    const res = await call('GET', `/webhooks/${sub}/deliveries`);
    expect(res.status).toBe(200);
    const items = (await res.json()) as Item[];
    expect(items.map((i) => i.id)).toEqual([d2, d1]);
    expect(items[0]!.event).toEqual({ id: e2, type: 'budget.alert', created_at: '2026-06-01T12:30:00.000Z' });
    expect(items[1]!.attempts.map((a) => a.attempt)).toEqual([1, 2]);
    expect(items[1]!.attempts[0]).toMatchObject({ succeeded: false, status_code: 500, error: 'http 500' });
    expect(items[1]!.attempts[1]!.succeeded).toBe(true);
    const text = JSON.stringify(items);
    expect(text).not.toContain('secretsecret');
    expect(text).not.toContain('secret_payload');
    expect(text).not.toContain('payload');
  });

  it('filters by status and event_type', async () => {
    const a = addEvent('incident.created');
    const b = addEvent('budget.alert');
    const d1 = addDelivery(a, sub, 'failed');
    const d2 = addDelivery(b, sub, 'failed');
    addDelivery(a, sub, 'succeeded');
    const ids = async (qs: string) => (await getJson<Item[]>(`/webhooks/${sub}/deliveries?${qs}`)).map((i) => i.id);
    expect(await ids('status=failed')).toEqual([d2, d1]);
    expect(await ids('event_type=budget.alert')).toEqual([d2]);
    expect(await ids('status=failed&event_type=incident.created')).toEqual([d1]);
    expect(await ids('status=pending')).toEqual([]);
  });

  it('applies limit default 50 and max 200', async () => {
    const e = addEvent('incident.created');
    for (let i = 0; i < 55; i++) addDelivery(e, sub);
    expect(await getJson<Item[]>(`/webhooks/${sub}/deliveries`)).toHaveLength(50);
    expect(await getJson<Item[]>(`/webhooks/${sub}/deliveries?limit=200`)).toHaveLength(55);
    expect(await getJson<Item[]>(`/webhooks/${sub}/deliveries?limit=3`)).toHaveLength(3);
    expect((await call('GET', `/webhooks/${sub}/deliveries?limit=201`)).status).toBe(400);
    expect((await call('GET', `/webhooks/${sub}/deliveries?limit=0`)).status).toBe(400);
  });

  it('pages with the before cursor without overlap', async () => {
    const e = addEvent('incident.created');
    const all: number[] = [];
    for (let i = 0; i < 7; i++) all.push(addDelivery(e, sub));
    const seen: number[] = [];
    let before: number | undefined;
    for (;;) {
      const qs = `limit=3${before === undefined ? '' : `&before=${before}`}`;
      const page = await getJson<Item[]>(`/webhooks/${sub}/deliveries?${qs}`);
      if (page.length === 0) break;
      seen.push(...page.map((i) => i.id));
      before = page[page.length - 1]!.id;
    }
    expect(seen).toEqual([...all].reverse());
  });

  it('rejects invalid filters with 400', async () => {
    for (const qs of ['status=bogus', 'before=abc', 'before=0', 'event_type=nope']) {
      const res = await call('GET', `/webhooks/${sub}/deliveries?${qs}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    }
  });

  it('404s for an unknown or non-numeric webhook', async () => {
    for (const id of ['999', 'abc']) {
      const res = await call('GET', `/webhooks/${id}/deliveries`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: `webhook ${id} not found` });
    }
  });
});

describe('GET /webhooks/:id/deliveries/:deliveryId', () => {
  it('returns the delivery with attempts', async () => {
    const e = addEvent('incident.created');
    const d = addDelivery(e, sub, 'succeeded');
    addAttempt(d, 1, true);
    const res = await call('GET', `/webhooks/${sub}/deliveries/${d}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Item;
    expect(body).toMatchObject({ id: d, subscription_id: sub, status: 'succeeded', event: { id: e, type: 'incident.created' } });
    expect(body.attempts).toHaveLength(1);
  });

  it('404s when the delivery belongs to another subscription, is unknown or non-numeric', async () => {
    const d = addDelivery(addEvent('incident.created'), other);
    for (const id of [String(d), '999', 'abc']) {
      const res = await call('GET', `/webhooks/${sub}/deliveries/${id}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: `delivery ${id} not found` });
    }
    expect((await call('GET', `/webhooks/999/deliveries/${d}`)).status).toBe(404);
  });
});

describe('POST /webhooks/:id/deliveries/:deliveryId/redeliver', () => {
  for (const status of ['succeeded', 'failed']) {
    it(`creates a new pending delivery from a ${status} one and leaves the old untouched`, async () => {
      const e = addEvent('incident.created');
      const d = addDelivery(e, sub, status);
      addAttempt(d, 1, status === 'succeeded');
      const before = db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(d);
      const res = await call('POST', `/webhooks/${sub}/deliveries/${d}/redeliver`);
      expect(res.status).toBe(201);
      const body = (await res.json()) as Item;
      expect(body.id).not.toBe(d);
      expect(body).toMatchObject({
        event_id: e,
        subscription_id: sub,
        status: 'pending',
        attempt_count: 0,
        next_attempt_at: now.toISOString(),
        attempts: [],
      });
      expect(db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(d)).toEqual(before);
      expect(db.prepare('SELECT COUNT(*) AS n FROM webhook_attempts WHERE delivery_id = ?').get(d)).toEqual({ n: 1 });
      expect(count()).toBe(2);
    });
  }

  it('409s when the subscription is paused and creates nothing', async () => {
    const d = addDelivery(addEvent('incident.created'), sub, 'failed');
    db.prepare('UPDATE webhook_subscriptions SET paused = 1 WHERE id = ?').run(sub);
    const res = await call('POST', `/webhooks/${sub}/deliveries/${d}/redeliver`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: `webhook ${sub} is paused` });
    expect(count()).toBe(1);
  });

  it('404s for unknown webhook, unknown delivery and cross-subscription delivery', async () => {
    const d = addDelivery(addEvent('incident.created'), other);
    expect((await call('POST', `/webhooks/999/deliveries/${d}/redeliver`)).status).toBe(404);
    expect((await call('POST', `/webhooks/${sub}/deliveries/999/redeliver`)).status).toBe(404);
    expect((await call('POST', `/webhooks/${sub}/deliveries/${d}/redeliver`)).status).toBe(404);
    expect(count()).toBe(1);
  });

  it('is picked up by the worker', async () => {
    vi.useFakeTimers();
    try {
      const d = addDelivery(addEvent('incident.created'), sub, 'failed');
      addAttempt(d, 1, false);
      const fresh = (await (await call('POST', `/webhooks/${sub}/deliveries/${d}/redeliver`)).json()) as Item;
      const fetchMock = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
      const w = startWebhookWorker(db, { intervalMs: 1000, now: () => now, fetch: fetchMock });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      w.stop();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const detail = await getJson<Item>(`/webhooks/${sub}/deliveries/${fresh.id}`);
      expect(detail.status).toBe('succeeded');
      expect(detail.attempts).toHaveLength(1);
      const old = await getJson<Item>(`/webhooks/${sub}/deliveries/${d}`);
      expect(old.status).toBe('failed');
      expect(old.attempts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
