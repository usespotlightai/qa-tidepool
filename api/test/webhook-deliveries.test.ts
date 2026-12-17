import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { testSecrets } from './secret-key.js';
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
const addDelivery = (eventId: number, subId: number, status = 'pending', createdAt = T0): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(eventId, subId, status, createdAt, createdAt).lastInsertRowid,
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

  describe('order', () => {
    const ids = async (qs: string) => (await getJson<Item[]>(`/webhooks/${sub}/deliveries?${qs}`)).map((i) => i.id);

    it('sorts by creation order, newest first by default', async () => {
      const e = addEvent('incident.created');
      const all = [addDelivery(e, sub), addDelivery(e, sub), addDelivery(e, sub)];
      expect(await ids('order=asc')).toEqual(all);
      expect(await ids('order=desc')).toEqual([...all].reverse());
      expect(await ids('')).toEqual([...all].reverse());
    });

    it('combines with limit, status and since', async () => {
      const e = addEvent('incident.created');
      const d1 = addDelivery(e, sub, 'failed', '2026-06-01T10:00:00.000Z');
      addDelivery(e, sub, 'succeeded', '2026-06-01T11:00:00.000Z');
      const d3 = addDelivery(e, sub, 'failed', '2026-06-01T12:00:00.000Z');
      const d4 = addDelivery(e, sub, 'failed', '2026-06-01T12:30:00.000Z');
      expect(await ids('order=asc&limit=2')).toEqual([d1, d1 + 1]);
      expect(await ids('order=asc&status=failed')).toEqual([d1, d3, d4]);
      expect(await ids('order=asc&status=failed&since=2026-06-01T12:00:00Z')).toEqual([d3, d4]);
    });

    it('gives a different ETag per order', async () => {
      const e = addEvent('incident.created');
      addDelivery(e, sub);
      addDelivery(e, sub);
      const asc = await call('GET', `/webhooks/${sub}/deliveries?order=asc`);
      const desc = await call('GET', `/webhooks/${sub}/deliveries?order=desc`);
      expect(asc.headers.get('etag')).not.toBe(desc.headers.get('etag'));
    });

    it('rejects any other value with 400', async () => {
      for (const v of ['bogus', 'ASC', '']) {
        const res = await call('GET', `/webhooks/${sub}/deliveries?order=${v}`);
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).toContain('order');
      }
    });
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

  describe('since', () => {
    const T1 = '2026-06-01T12:30:00.000Z';
    const T2 = '2026-06-01T13:00:00.000Z';
    let d0: number;
    let d1: number;
    let d2: number;
    beforeEach(() => {
      const e = addEvent('incident.created');
      d0 = addDelivery(e, sub, 'failed', T0);
      d1 = addDelivery(e, sub, 'succeeded', T1);
      d2 = addDelivery(e, sub, 'failed', T2);
      addDelivery(e, other, 'failed', T2);
    });
    const ids = async (qs: string) => (await getJson<Item[]>(`/webhooks/${sub}/deliveries?${qs}`)).map((i) => i.id);

    it('is inclusive and excludes earlier rows', async () => {
      expect(await ids(`since=${T0}`)).toEqual([d2, d1, d0]);
      expect(await ids(`since=${T1}`)).toEqual([d2, d1]);
      expect(await ids('since=2026-06-01T12:30:00.001Z')).toEqual([d2]);
    });

    it('treats an offset form like the equivalent Z form', async () => {
      expect(await ids('since=2026-06-01T14:30:00%2B02:00')).toEqual([d2, d1]);
    });

    it('combines with status, limit and before', async () => {
      expect(await ids(`since=${T1}&status=failed`)).toEqual([d2]);
      expect(await ids(`since=${T1}&limit=1`)).toEqual([d2]);
      expect(await ids(`since=${T1}&before=${d2}`)).toEqual([d1]);
    });

    it('returns an empty list for a future since', async () => {
      const res = await call('GET', `/webhooks/${sub}/deliveries?since=2030-01-01T00:00:00Z`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    });

    it('is a 400 for a value that is not an ISO time with an offset', async () => {
      for (const v of ['garbage', '2026-06-01', '2026-13-45T00:00:00Z', '']) {
        const res = await call('GET', `/webhooks/${sub}/deliveries?since=${v}`);
        expect(res.status, v).toBe(400);
      }
    });

    it('is still a 404 for an unknown webhook', async () => {
      expect((await call('GET', `/webhooks/9999/deliveries?since=${T0}`)).status).toBe(404);
    });

    describe('with until', () => {
      it('until alone is inclusive and excludes later rows', async () => {
        expect(await ids(`until=${T1}`)).toEqual([d1, d0]);
        expect(await ids('until=2026-06-01T12:29:59.999Z')).toEqual([d0]);
      });

      it('since and until give a window, and equal bounds a single instant', async () => {
        expect(await ids(`since=${T1}&until=${T2}`)).toEqual([d2, d1]);
        expect(await ids(`since=${T1}&until=${T1}`)).toEqual([d1]);
      });

      it('honours an offset form', async () => {
        expect(await ids('until=2026-06-01T14:30:00%2B02:00')).toEqual([d1, d0]);
      });

      it('X-Total-Count reflects until', async () => {
        const res = await call('GET', `/webhooks/${sub}/deliveries?until=${T1}&limit=1`);
        expect(res.headers.get('x-total-count')).toBe('2');
      });

      it('is a 400 naming until when before since, even for an unknown webhook', async () => {
        for (const id of [sub, 9999]) {
          const res = await call('GET', `/webhooks/${id}/deliveries?since=${T2}&until=${T1}`);
          expect(res.status).toBe(400);
          const body = (await res.json()) as { issues: { path: string[] }[] };
          expect(body.issues[0]?.path).toEqual(['until']);
        }
      });

      it('compares instants, not strings, across offsets', async () => {
        expect((await call('GET', `/webhooks/${sub}/deliveries?since=2026-06-01T12:00:00Z&until=2026-06-01T13:30:00%2B02:00`)).status).toBe(400);
        expect((await call('GET', `/webhooks/${sub}/deliveries?since=2026-06-01T12:00:00Z&until=2026-06-01T14:00:00%2B02:00`)).status).toBe(200);
      });

      it('is a 400 for a malformed value', async () => {
        for (const v of ['garbage', '2026-06-01', '']) {
          expect((await call('GET', `/webhooks/${sub}/deliveries?until=${v}`)).status, v).toBe(400);
        }
      });

      it('is logged', async () => {
        await call('GET', `/webhooks/${sub}/deliveries?until=${T1}`);
        expect(console.log).toHaveBeenCalledWith(
          `webhook.deliveries_listed webhook_id=${sub} until=${T1} returned=2 total=2`,
        );
      });
    });

    it('logs only when since is given', async () => {
      await call('GET', `/webhooks/${sub}/deliveries`);
      expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('webhook.deliveries_listed'));
      await call('GET', `/webhooks/${sub}/deliveries?since=${T1}`);
      expect(console.log).toHaveBeenCalledWith(
        `webhook.deliveries_listed webhook_id=${sub} since=${T1} returned=2 total=2`,
      );
    });
  });
});

describe('GET /webhooks/:id/deliveries unknown query parameters', () => {
  it('accepts a known parameter', async () => {
    const res = await call('GET', `/webhooks/${sub}/deliveries?limit=1`);
    expect(res.status).toBe(200);
  });

  it('rejects an unknown parameter with a 400 naming it', async () => {
    const res = await call('GET', `/webhooks/${sub}/deliveries?bogus=1`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body)).toContain('bogus');
  });

  it('rejects a known parameter combined with an unknown one', async () => {
    const res = await call('GET', `/webhooks/${sub}/deliveries?status=pending&bogus=1`);
    expect(res.status).toBe(400);
  });

  it('validates before the 404 for an unknown webhook', async () => {
    const res = await call('GET', '/webhooks/999/deliveries?bogus=1');
    expect(res.status).toBe(400);
  });
});

describe('GET /webhooks/:id/deliveries ETag', () => {
  const get = (path: string, inm?: string) =>
    app.request(path, { headers: inm === undefined ? {} : { 'If-None-Match': inm } });

  it('answers a matching If-None-Match with 304 and no body', async () => {
    addDelivery(addEvent('incident.created'), sub);
    const first = await get(`/webhooks/${sub}/deliveries`);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag') as string;
    expect(etag).toMatch(/^W\/"[0-9a-f]+"$/);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    for (const inm of [etag, etag.slice(2), `W/"nope", ${etag}`, '*']) {
      const res = await get(`/webhooks/${sub}/deliveries`, inm);
      expect(res.status).toBe(304);
      expect(await res.text()).toBe('');
      expect(res.headers.get('etag')).toBe(etag);
    }
    expect(info).toHaveBeenCalledWith(`webhook.deliveries_not_modified webhook_id=${sub} returned=1 total=1`);
  });

  it('answers a mismatching If-None-Match with 200 and the body', async () => {
    addDelivery(addEvent('incident.created'), sub);
    const res = await get(`/webhooks/${sub}/deliveries`, 'W/"nope"');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeTruthy();
    expect(((await res.json()) as Item[]).length).toBe(1);
  });

  it('changes the ETag when a delivery is added', async () => {
    addDelivery(addEvent('incident.created'), sub);
    const a = (await get(`/webhooks/${sub}/deliveries`)).headers.get('etag');
    addDelivery(addEvent('incident.created'), sub);
    const b = (await get(`/webhooks/${sub}/deliveries`)).headers.get('etag');
    expect(b).not.toBe(a);
  });

  it('never answers 304 on 404 or 400', async () => {
    const nf = await get('/webhooks/9999/deliveries', '*');
    expect(nf.status).toBe(404);
    expect(nf.headers.get('etag')).toBeNull();
    const bad = await get(`/webhooks/${sub}/deliveries?limit=0`, '*');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('etag')).toBeNull();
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

  const redeliver = (d: number) => call('POST', `/webhooks/${sub}/deliveries/${d}/redeliver`);
  const setPending = (d: number, nextAt: string, updatedAt = T0, attempts = 1): void => {
    db.prepare(
      "UPDATE webhook_deliveries SET status = 'pending', attempt_count = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
    ).run(attempts, nextAt, updatedAt, d);
  };
  const RETRY = '2026-06-01T14:00:00.000Z';

  it('takes over a pending delivery: same id, one row, due now, history kept, 200', async () => {
    const e = addEvent('incident.created');
    const d = addDelivery(e, sub);
    addAttempt(d, 1, false);
    setPending(d, RETRY);
    const res = await redeliver(d);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Item;
    expect(body).toMatchObject({
      id: d,
      status: 'pending',
      attempt_count: 1,
      next_attempt_at: now.toISOString(),
      updated_at: now.toISOString(),
    });
    expect(body.attempts).toHaveLength(1);
    expect(count()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM webhook_attempts').get()).toEqual({ n: 1 });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ event: 'webhook.redelivered', id: d, source_delivery_id: d, subscription_id: sub, taken_over: true }),
    );
  });

  it('takes over a pending sibling when the named delivery is failed', async () => {
    const e = addEvent('incident.created');
    const failed = addDelivery(e, sub, 'failed');
    const pending = addDelivery(e, sub);
    setPending(pending, RETRY);
    const res = await redeliver(failed);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Item).id).toBe(pending);
    expect(count()).toBe(2);
  });

  it('takes over the oldest of several pending deliveries', async () => {
    const e = addEvent('incident.created');
    const a = addDelivery(e, sub);
    const b = addDelivery(e, sub);
    setPending(a, RETRY);
    setPending(b, RETRY);
    const res = await redeliver(b);
    expect(((await res.json()) as Item).id).toBe(a);
    expect(db.prepare('SELECT next_attempt_at FROM webhook_deliveries WHERE id = ?').get(b)).toEqual({ next_attempt_at: RETRY });
  });

  it('ignores pending deliveries of another event or subscription', async () => {
    const e = addEvent('incident.created');
    const failed = addDelivery(e, sub, 'failed');
    setPending(addDelivery(addEvent('incident.created'), sub), RETRY);
    setPending(addDelivery(e, other), RETRY);
    const res = await redeliver(failed);
    expect(res.status).toBe(201);
    expect(count()).toBe(4);
  });

  it('leaves an in-flight (leased) pending delivery untouched and returns 200', async () => {
    const d = addDelivery(addEvent('incident.created'), sub);
    const lease = new Date(now.getTime() + 15_000).toISOString();
    setPending(d, lease, now.toISOString(), 0);
    const res = await redeliver(d);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Item).next_attempt_at).toBe(lease);
    expect(db.prepare('SELECT updated_at FROM webhook_deliveries WHERE id = ?').get(d)).toEqual({ updated_at: now.toISOString() });
    expect(count()).toBe(1);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"in_flight":true'));
  });

  it('409s for a paused subscription even when a delivery is pending', async () => {
    const d = addDelivery(addEvent('incident.created'), sub);
    setPending(d, RETRY);
    db.prepare('UPDATE webhook_subscriptions SET paused = 1 WHERE id = ?').run(sub);
    expect((await redeliver(d)).status).toBe(409);
    expect(db.prepare('SELECT next_attempt_at FROM webhook_deliveries WHERE id = ?').get(d)).toEqual({ next_attempt_at: RETRY });
  });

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
      const w = startWebhookWorker(db, { intervalMs: 1000, now: () => now, fetch: fetchMock, secrets: testSecrets });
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

  describe('X-Total-Count', () => {
    const total = (res: Response) => res.headers.get('x-total-count');
    it('is 0 on an empty list', async () => {
      const res = await call('GET', `/webhooks/${sub}/deliveries`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
      expect(total(res)).toBe('0');
    });
    it('counts all of the webhook\'s deliveries before limit and before, and honours filters', async () => {
      const e = addEvent('incident.created');
      const ids = [
        addDelivery(e, sub, 'failed', '2026-06-01T10:00:00.000Z'),
        addDelivery(e, sub, 'succeeded', '2026-06-01T11:00:00.000Z'),
        addDelivery(e, sub, 'failed', '2026-06-01T12:00:00.000Z'),
      ];
      addDelivery(e, other, 'failed');
      const limited = await call('GET', `/webhooks/${sub}/deliveries?limit=2`);
      expect(((await limited.json()) as Item[]).length).toBe(2);
      expect(total(limited)).toBe('3');
      expect(total(await call('GET', `/webhooks/${sub}/deliveries?before=${ids[1]}`))).toBe('3');
      expect(total(await call('GET', `/webhooks/${sub}/deliveries?status=failed`))).toBe('2');
      expect(total(await call('GET', `/webhooks/${sub}/deliveries?since=2026-06-01T11:00:00Z`))).toBe('2');
    });
    it('is set on 304 and absent on 404 and 400', async () => {
      addDelivery(addEvent('incident.created'), sub);
      const first = await call('GET', `/webhooks/${sub}/deliveries`);
      const res = await app.request(`/webhooks/${sub}/deliveries`, {
        headers: { 'If-None-Match': first.headers.get('etag') as string },
      });
      expect(res.status).toBe(304);
      expect(total(res)).toBe('1');
      const nf = await call('GET', '/webhooks/9999/deliveries');
      expect(nf.status).toBe(404);
      expect(total(nf)).toBeNull();
      const bad = await call('GET', `/webhooks/${sub}/deliveries?limit=0`);
      expect(bad.status).toBe(400);
      expect(total(bad)).toBeNull();
    });
  });
});

describe('GET /webhooks/:id/deliveries nosniff', () => {
  it.each([
    ['200', () => `/webhooks/${sub}/deliveries`, 200],
    ['400 from the query validator', () => `/webhooks/${sub}/deliveries?limit=0`, 400],
    ['400 for an unknown query parameter', () => `/webhooks/${sub}/deliveries?bogus=1`, 400],
    ['404 for an unknown webhook', () => '/webhooks/999999/deliveries', 404],
  ])('sends X-Content-Type-Options: nosniff on %s', async (_name, path, status) => {
    const res = await call('GET', path());
    expect(res.status).toBe(status);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends X-Content-Type-Options: nosniff on 304', async () => {
    const first = await app.request(`/webhooks/${sub}/deliveries`);
    const etag = first.headers.get('etag') as string;
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const res = await app.request(`/webhooks/${sub}/deliveries`, { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('GET /webhooks/:id/deliveries Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await call('GET', `/webhooks/${sub}/deliveries`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on an unknown webhook 404', async () => {
    const res = await call('GET', '/webhooks/99999/deliveries');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a validation 400', async () => {
    const res = await call('GET', `/webhooks/${sub}/deliveries?limit=0`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 304', async () => {
    const first = await call('GET', `/webhooks/${sub}/deliveries`);
    const etag = first.headers.get('etag')!;
    const res = await app.request(`/webhooks/${sub}/deliveries`, { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /webhooks/:id/deliveries Vary', () => {
  it.each([
    ['200', () => `/webhooks/${sub}/deliveries`, 200],
    ['400 from the query validator', () => `/webhooks/${sub}/deliveries?limit=0`, 400],
    ['404 for an unknown webhook', () => '/webhooks/999999/deliveries', 404],
  ])('sends Vary: Accept-Encoding on %s', async (_name, path, status) => {
    const res = await call('GET', path());
    expect(res.status).toBe(status);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on 304', async () => {
    const first = await app.request(`/webhooks/${sub}/deliveries`);
    const etag = first.headers.get('etag') as string;
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const res = await app.request(`/webhooks/${sub}/deliveries`, { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });
});
