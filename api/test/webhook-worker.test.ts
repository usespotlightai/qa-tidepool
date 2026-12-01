import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { pingEventData, recordEvent, type DeliveryRow } from '../src/webhook-events.js';
import { testSecrets } from './secret-key.js';
import { startWebhookWorker } from '../src/webhook-worker.js';

const T0 = Date.parse('2026-06-01T12:00:00.000Z');
let db: Db;
let clock: number;
let subId: number;
const fetchMock = vi.fn<typeof fetch>();
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const status = (id: number): DeliveryRow['status'] =>
  (db.prepare('SELECT status FROM webhook_deliveries WHERE id = ?').get(id) as { status: DeliveryRow['status'] }).status;
const record = (): number =>
  recordEvent(db, { type: 'incident.created', service_id: null, data: pingEventData(subId) }, new Date(clock))
    .deliveries[0]!.id;
const start = (extra: Partial<Parameters<typeof startWebhookWorker>[1]> = {}) =>
  startWebhookWorker(db, { intervalMs: 1000, now: () => new Date(clock), fetch: fetchMock, secrets: testSecrets, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  clock = T0;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response('ok', { status: 200 }));
  db = openDb(':memory:');
  const at = new Date(clock).toISOString();
  subId = Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
      )
      .run(at, at).lastInsertRowid,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('startWebhookWorker', () => {
  it('sends a due delivery on the first tick', async () => {
    const id = record();
    const w = start();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(status(id)).toBe('succeeded');
    w.stop();
  });

  it('leaves a paused subscription pending, then sends after resume', async () => {
    const id = record();
    db.prepare('UPDATE webhook_subscriptions SET paused = 1').run();
    const w = start();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(status(id)).toBe('pending');
    db.prepare('UPDATE webhook_subscriptions SET paused = 0').run();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(status(id)).toBe('succeeded');
    w.stop();
  });

  it('skips a delivery that is not yet due and sends it once due', async () => {
    const id = record();
    db.prepare('UPDATE webhook_deliveries SET next_attempt_at = ? WHERE id = ?').run(
      new Date(T0 + 60_000).toISOString(),
      id,
    );
    const w = start();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    clock = T0 + 60_000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it('does not double-send when ticks overlap a slow send', async () => {
    record();
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((r) => (release = r)));
    const w = start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release(new Response('ok', { status: 200 }));
    await flush();
    w.stop();
  });

  it('does not double-send across two workers sharing a db', async () => {
    record();
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((r) => (release = r)));
    const a = start();
    const b = start();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release(new Response('ok', { status: 200 }));
    await flush();
    a.stop();
    b.stop();
  });

  it('re-sends after the lease expires if the send never finished', async () => {
    record();
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    const w = start({ timeoutMs: 1000 });
    await flush();
    w.stop();
    clock = T0 + 1000 + 5000 + 1;
    fetchMock.mockImplementation(async () => new Response('ok', { status: 200 }));
    const w2 = start({ timeoutMs: 1000 });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    w2.stop();
  });

  it('keeps going when one delivery throws and reports it', async () => {
    const a = record();
    const b = record();
    fetchMock.mockImplementation(async () => new Response('ok', { status: 200 }));
    db.prepare('UPDATE webhook_events SET payload = ? WHERE id = (SELECT event_id FROM webhook_deliveries WHERE id = ?)').run(
      'not json',
      a,
    );
    const onError = vi.fn();
    const w = start({ onError });
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(status(b)).toBe('succeeded');
    w.stop();
  });

  it('logs a gave-up delivery', async () => {
    record();
    fetchMock.mockImplementation(async () => new Response('x', { status: 500 }));
    const w = start({ maxAttempts: 1 });
    await flush();
    const logged = vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
    expect(logged.some((l) => l.includes('webhook_delivery_failed'))).toBe(true);
    w.stop();
  });

  it('stop() ends further ticks', async () => {
    const w = start();
    await flush();
    w.stop();
    record();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends the event exactly once when a pending retry is taken over by redeliver', async () => {
    const id = record();
    fetchMock.mockImplementationOnce(async () => new Response('no', { status: 500 }));
    const w = start();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(status(id)).toBe('pending');
    const retryAt = (db.prepare('SELECT next_attempt_at AS n FROM webhook_deliveries WHERE id = ?').get(id) as { n: string }).n;
    expect(Date.parse(retryAt)).toBeGreaterThan(clock);
    const app = createApp(db, { now: () => new Date(clock) });
    const res = await app.request(`/webhooks/${subId}/deliveries/${id}/redeliver`, { method: 'POST' });
    expect(res.status).toBe(200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(status(id)).toBe('succeeded');
    clock = Date.parse(retryAt) + 1000;
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as { n: number }).n).toBe(1);
    w.stop();
  });
});
