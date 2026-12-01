import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import {
  backoffMs,
  deliverOne,
  isLeased,
  sendDeliveryNow,
  signBody,
  type AttemptRow,
  type DeliveryOptions,
} from '../src/webhook-delivery.js';
import { testSecrets } from './secret-key.js';
import { eventBody, pingEventData, recordEvent, type DeliveryRow } from '../src/webhook-events.js';

const SECRET = 'secretsecretsecret';
let db: Db;
let clock: number;
let subId: number;
let deliveryId: number;
const fetchMock = vi.fn<typeof fetch>();
const opts = (over: Partial<DeliveryOptions> = {}): DeliveryOptions => ({
  now: () => new Date(clock),
  fetch: fetchMock,
  timeoutMs: 10_000,
  maxAttempts: 6,
  secrets: testSecrets,
  ...over,
});
const delivery = (): DeliveryRow =>
  db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(deliveryId) as DeliveryRow;
const attempts = (): AttemptRow[] =>
  db.prepare('SELECT * FROM webhook_attempts WHERE delivery_id = ? ORDER BY attempt').all(deliveryId) as AttemptRow[];

beforeEach(() => {
  clock = Date.parse('2026-06-01T12:00:00.000Z');
  fetchMock.mockReset();
  db = openDb(':memory:');
  const at = new Date(clock).toISOString();
  subId = Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
         VALUES ('https://example.com/h', ?, '["webhook.ping","incident.created"]', ?, ?)`,
      )
      .run(SECRET, at, at).lastInsertRowid,
  );
  const { deliveries } = recordEvent(
    db,
    { type: 'incident.created', service_id: null, data: pingEventData(subId) },
    new Date(clock),
  );
  deliveryId = deliveries[0]!.id;
});

describe('signBody', () => {
  it('matches the RFC 4231 test case 2 vector', () => {
    expect(signBody('Jefe', 'what do ya want for nothing?')).toBe(
      'sha256=5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });
});

describe('backoffMs', () => {
  it('doubles from 30s and caps at 1h', () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000]);
    expect(backoffMs(7)).toBe(1_920_000);
    expect(backoffMs(8)).toBe(3_600_000);
    expect(backoffMs(30)).toBe(3_600_000);
  });
});

describe('deliverOne', () => {
  it('sends the signed raw body with the contract headers on 2xx', async () => {
    fetchMock.mockImplementation(async () => {
      clock += 42;
      return new Response(null, { status: 204 });
    });
    const res = await deliverOne(db, deliveryId, opts());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://example.com/h');
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('manual');
    const event = db.prepare('SELECT * FROM webhook_events').get() as Parameters<typeof eventBody>[0];
    expect(init?.body).toBe(eventBody(event));
    const h = init?.headers as Record<string, string>;
    expect(h['Content-Type']).toBe('application/json');
    expect(h['User-Agent']).toBe('Tidepool-Webhooks/1');
    expect(h['X-Tidepool-Event']).toBe('incident.created');
    expect(h['X-Tidepool-Delivery']).toBe(String(deliveryId));
    expect(h['X-Tidepool-Timestamp']).toBe(String(Math.floor(Date.parse('2026-06-01T12:00:00Z') / 1000)));
    const expected = `sha256=${createHmac('sha256', SECRET).update(String(init?.body)).digest('hex')}`;
    expect(h['X-Tidepool-Signature']).toBe(expected);
    expect(res?.delivery).toMatchObject({ status: 'succeeded', attempt_count: 1, next_attempt_at: null });
    expect(attempts()).toMatchObject([{ attempt: 1, status_code: 204, error: null, succeeded: 1, duration_ms: 42 }]);
  });

  it.each([400, 404, 500, 503])('fails and reschedules on %i', async (code) => {
    fetchMock.mockResolvedValue(new Response('no', { status: code }));
    await deliverOne(db, deliveryId, opts());
    expect(delivery()).toMatchObject({
      status: 'pending',
      attempt_count: 1,
      next_attempt_at: new Date(clock + 30_000).toISOString(),
    });
    expect(attempts()).toMatchObject([{ status_code: code, error: `HTTP ${code}`, succeeded: 0 }]);
  });

  it('counts a 3xx as a failure', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 302, headers: { Location: 'https://x' } }));
    await deliverOne(db, deliveryId, opts());
    expect(delivery().status).toBe('pending');
    expect(attempts()[0]).toMatchObject({ status_code: 302, error: 'HTTP 302', succeeded: 0 });
  });

  it('records a network error with a null status code', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await deliverOne(db, deliveryId, opts());
    expect(attempts()[0]).toMatchObject({ status_code: null, error: 'connect ECONNREFUSED', succeeded: 0 });
    expect(delivery().status).toBe('pending');
  });

  it('truncates long error text to 500 chars', async () => {
    fetchMock.mockRejectedValue(new Error('x'.repeat(900)));
    await deliverOne(db, deliveryId, opts());
    expect(attempts()[0]!.error).toHaveLength(500);
  });

  it('aborts on timeout and records "timeout"', async () => {
    fetchMock.mockImplementation(
      (_u, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('This operation was aborted')));
        }),
    );
    await deliverOne(db, deliveryId, opts({ timeoutMs: 20 }));
    expect(attempts()[0]).toMatchObject({ status_code: null, error: 'timeout', succeeded: 0 });
    expect(delivery().status).toBe('pending');
  });

  it('follows the backoff schedule then gives up after maxAttempts', async () => {
    fetchMock.mockResolvedValue(new Response('x', { status: 500 }));
    const delays = [30_000, 60_000, 120_000, 240_000, 480_000];
    for (let n = 1; n <= 5; n++) {
      clock = Date.parse(delivery().next_attempt_at ?? new Date(clock).toISOString());
      await deliverOne(db, deliveryId, opts());
      expect(delivery()).toMatchObject({
        status: 'pending',
        attempt_count: n,
        next_attempt_at: new Date(clock + delays[n - 1]!).toISOString(),
      });
    }
    clock = Date.parse(delivery().next_attempt_at!);
    await deliverOne(db, deliveryId, opts());
    expect(delivery()).toMatchObject({ status: 'failed', attempt_count: 6, next_attempt_at: null });
    expect(attempts().map((a) => a.attempt)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await deliverOne(db, deliveryId, opts())).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('does not send a delivery that is not yet due', async () => {
    fetchMock.mockResolvedValue(new Response('x', { status: 500 }));
    await deliverOne(db, deliveryId, opts());
    expect(await deliverOne(db, deliveryId, opts())).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not send for a paused subscription, then sends after resume', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    db.prepare('UPDATE webhook_subscriptions SET paused = 1 WHERE id = ?').run(subId);
    expect(await deliverOne(db, deliveryId, opts())).toBeNull();
    expect(delivery().status).toBe('pending');
    db.prepare('UPDATE webhook_subscriptions SET paused = 0 WHERE id = ?').run(subId);
    expect((await deliverOne(db, deliveryId, opts()))?.delivery.status).toBe('succeeded');
  });

  it('never double-sends while an attempt is in flight', async () => {
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((r) => (release = r)));
    const first = deliverOne(db, deliveryId, opts());
    expect(await deliverOne(db, deliveryId, opts())).toBeNull();
    release(new Response('ok', { status: 200 }));
    await first;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('becomes due again once a crashed claim lease expires', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    void deliverOne(db, deliveryId, opts());
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    expect(await deliverOne(db, deliveryId, opts())).toBeNull();
    clock += 10_000 + 5_000 + 1;
    expect((await deliverOne(db, deliveryId, opts()))?.delivery.status).toBe('succeeded');
  });
});

describe('sendDeliveryNow', () => {
  it('marks failed on the first failure without rescheduling', async () => {
    fetchMock.mockResolvedValue(new Response('x', { status: 500 }));
    const res = await sendDeliveryNow(db, deliveryId, opts());
    expect(res?.delivery).toMatchObject({ status: 'failed', attempt_count: 1, next_attempt_at: null });
    expect(res?.attempt.error).toBe('HTTP 500');
  });

  it('works on a paused subscription and records success', async () => {
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
    db.prepare('UPDATE webhook_subscriptions SET paused = 1 WHERE id = ?').run(subId);
    const res = await sendDeliveryNow(db, deliveryId, opts());
    expect(res?.delivery.status).toBe('succeeded');
  });
});

describe('isLeased', () => {
  const row = (status: DeliveryRow['status'], next: string | null, upd: string) => ({
    status,
    next_attempt_at: next,
    updated_at: upd,
  });
  it('is true only for a pending row carrying a claim lease', () => {
    const t = '2026-06-01T12:00:00.000Z';
    expect(isLeased(row('pending', '2026-06-01T12:00:15.000Z', t), 10_000)).toBe(true);
    expect(isLeased(row('pending', '2026-06-01T12:00:30.000Z', t), 10_000)).toBe(false);
    expect(isLeased(row('pending', null, t), 10_000)).toBe(false);
    expect(isLeased(row('failed', '2026-06-01T12:00:15.000Z', t), 10_000)).toBe(false);
  });
});
