import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { TEST_KEY } from './secret-key.js';
import { openDb, type Db } from '../src/db.js';

type Sub = { id: number; secret: string };
type PingBody = {
  delivery: { id: number; subscription_id: number; status: string; attempt_count: number; next_attempt_at: string | null };
  attempt: { delivery_id: number; attempt: number; status_code: number | null; duration_ms: number; error: string | null };
};

let app: Hono;
let db: Db;
let now: Date;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const create = async (extra: Record<string, unknown> = {}): Promise<Sub> =>
  (await (
    await call('POST', '/webhooks', { url: 'https://example.com/hook', event_types: ['incident.created'], ...extra })
  ).json()) as Sub;
const ping = (id: number | string) => call('POST', `/webhooks/${id}/ping`);

beforeEach(() => {
  now = new Date('2026-06-01T12:00:00.000Z');
  db = openDb(':memory:');
  fetchMock = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
  app = createApp(db, { now: () => now, webhookFetch: fetchMock, secretKey: TEST_KEY });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('POST /webhooks/:id/ping', () => {
  it('sends once and returns the succeeded delivery and attempt', async () => {
    const sub = await create();
    const res = await ping(sub.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PingBody;
    expect(body.delivery).toMatchObject({
      subscription_id: sub.id,
      status: 'succeeded',
      attempt_count: 1,
      next_attempt_at: null,
    });
    expect(body.attempt).toMatchObject({ delivery_id: body.delivery.id, attempt: 1, status_code: 200, error: null });
    expect(typeof body.attempt.duration_ms).toBe('number');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves the delivery failed on a 500, without retrying', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 500 }));
    const sub = await create();
    const res = await ping(sub.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PingBody;
    expect(body.delivery).toMatchObject({ status: 'failed', attempt_count: 1, next_attempt_at: null });
    expect(body.attempt).toMatchObject({ status_code: 500, error: 'HTTP 500' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a network error', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const sub = await create();
    const body = (await (await ping(sub.id)).json()) as PingBody;
    expect(body.delivery.status).toBe('failed');
    expect(body.attempt.status_code).toBeNull();
    expect(body.attempt.error).toContain('ECONNREFUSED');
  });

  it('pings a paused subscription', async () => {
    const sub = await create({ paused: true });
    const body = (await (await ping(sub.id)).json()) as PingBody;
    expect(body.delivery.status).toBe('succeeded');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('404s on unknown and non-numeric ids', async () => {
    const res = await ping(999);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'webhook 999 not found' });
    expect((await ping('abc')).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('signs the body so a receiver can verify it', async () => {
    const sub = await create();
    const out = (await (await ping(sub.id)).json()) as PingBody;
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://example.com/hook');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    const raw = init.body as string;
    const expected = `sha256=${createHmac('sha256', sub.secret).update(raw).digest('hex')}`;
    expect(headers['X-Tidepool-Signature']).toBe(expected);
    expect(headers['X-Tidepool-Event']).toBe('webhook.ping');
    expect(headers['X-Tidepool-Delivery']).toBe(String(out.delivery.id));
    const parsed = JSON.parse(raw) as { type: string; data: { message: string; subscription_id: number } };
    expect(parsed.type).toBe('webhook.ping');
    expect(parsed.data).toEqual({ message: 'Tidepool test ping', subscription_id: sub.id });
  });

  it('creates a delivery only for the pinged subscription and ignores its filters', async () => {
    const svc = Number(
      db.prepare("INSERT INTO services (name, owner_team) VALUES ('api', 'ops')").run().lastInsertRowid,
    );
    await create({ event_types: ['incident.created'] });
    await create();
    const filtered = await create({ service_id: svc, event_types: ['budget.alert'] });
    await ping(filtered.id);
    const rows = db.prepare('SELECT subscription_id FROM webhook_deliveries').all();
    expect(rows).toEqual([{ subscription_id: filtered.id }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const ev = db.prepare('SELECT type, service_id FROM webhook_events').all();
    expect(ev).toEqual([{ type: 'webhook.ping', service_id: null }]);
  });

  it('shows the attempt in the delivery log', async () => {
    const sub = await create();
    const body = (await (await ping(sub.id)).json()) as PingBody;
    const rows = db.prepare('SELECT * FROM webhook_attempts').all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ delivery_id: body.delivery.id, attempt: 1, status_code: 200 });
    expect(body.attempt).toMatchObject(rows[0] as object);
  });
});
