import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { deliverOne, type AttemptRow, type DeliveryOptions } from '../src/webhook-delivery.js';
import { pingEventData, recordEvent } from '../src/webhook-events.js';
import { checkWebhookUrl } from '../src/webhook-url-guard.js';
import { TEST_KEY, testSecrets } from './secret-key.js';

beforeEach(() => {
  vi.stubEnv('TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS', '0');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const blocked = [
  'ftp://example.com/h',
  'http://localhost/h',
  'http://LOCALHOST./h',
  'http://a.localhost/h',
  'http://127.0.0.1/h',
  'http://127.1.2.3/h',
  'http://[::1]/h',
  'http://10.0.0.1/h',
  'http://172.16.0.1/h',
  'http://172.31.255.255/h',
  'http://192.168.1.1/h',
  'http://169.254.169.254/latest/meta-data',
  'http://[fe80::1]/h',
  'http://100.64.0.1/h',
  'http://100.127.255.255/h',
  'http://0.0.0.0/h',
  'http://[::]/h',
  'http://[fc00::1]/h',
  'http://[fd12::1]/h',
  'http://[::ffff:127.0.0.1]/h',
  'http://[::ffff:7f00:1]/h',
  'http://[::ffff:10.0.0.1]/h',
  'http://2130706433/h',
  'http://0x7f000001/h',
  'http://0x7f.1/h',
  'http://0177.0.0.1/h',
  'http://2852039166/h',
];
const allowed = [
  'https://example.com/h',
  'http://8.8.8.8/h',
  'http://172.32.0.1/h',
  'http://172.15.0.1/h',
  'http://100.128.0.1/h',
  'http://100.63.0.1/h',
  'http://[2606:4700::1]/h',
  'http://[::ffff:8.8.8.8]/h',
];

describe('checkWebhookUrl', () => {
  it.each(blocked)('rejects %s', (u) => {
    expect(checkWebhookUrl(u)).not.toBeNull();
  });
  it.each(allowed)('accepts %s', (u) => {
    expect(checkWebhookUrl(u)).toBeNull();
  });
});

describe('create/update validation', () => {
  let app: Hono;
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  beforeEach(() => {
    app = createApp(openDb(':memory:'), { secretKey: TEST_KEY });
  });

  it('POST rejects a private URL with a url issue', async () => {
    const res = await call('POST', '/webhooks', { url: 'http://169.254.169.254/', event_types: ['incident.created'] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[] }[] };
    expect(body.issues[0]!.path).toEqual(['url']);
  });
  it('PATCH rejects a private URL', async () => {
    const ok = await call('POST', '/webhooks', { url: 'https://example.com/h', event_types: ['incident.created'] });
    const { id } = (await ok.json()) as { id: number };
    const res = await call('PATCH', `/webhooks/${id}`, { url: 'http://10.0.0.5/h' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { issues: { path: string[] }[] }).issues[0]!.path).toEqual(['url']);
  });
  it('env flag bypasses the check', async () => {
    vi.stubEnv('TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS', '1');
    const res = await call('POST', '/webhooks', { url: 'http://localhost:9/h', event_types: ['incident.created'] });
    expect(res.status).toBe(201);
  });
});

describe('delivery time', () => {
  let db: Db;
  let deliveryId: number;
  const clock = Date.parse('2026-06-01T12:00:00.000Z');
  const fetchMock = vi.fn<typeof fetch>();
  const opts = (over: Partial<DeliveryOptions> = {}): DeliveryOptions => ({
    now: () => new Date(clock),
    fetch: fetchMock,
    timeoutMs: 10_000,
    maxAttempts: 6,
    secrets: testSecrets,
    ...over,
  });
  const attempts = () => db.prepare('SELECT * FROM webhook_attempts').all() as AttemptRow[];

  const setup = (url: string) => {
    db = openDb(':memory:');
    const at = new Date(clock).toISOString();
    const subId = Number(
      db
        .prepare(
          `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
           VALUES (?, 'secretsecretsecret', '["incident.created"]', ?, ?)`,
        )
        .run(url, at, at).lastInsertRowid,
    );
    const { deliveries } = recordEvent(
      db,
      { type: 'incident.created', service_id: null, data: pingEventData(subId) },
      new Date(clock),
    );
    deliveryId = deliveries[0]!.id;
  };
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('ok', { status: 200 }));
  });

  it('refuses a hostname that resolves to a private address, without fetching', async () => {
    setup('https://rebind.example.com/h');
    const res = await deliverOne(db, deliveryId, opts({ resolve: async () => ['10.1.2.3'] }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res?.attempt.succeeded).toBe(0);
    expect(res?.attempt.status_code).toBeNull();
    expect(res?.attempt.error).toContain('webhook target refused');
    expect(res?.attempt.error).toContain('10.1.2.3');
    expect(attempts()).toHaveLength(1);
  });
  it('refuses a mixed public + private answer', async () => {
    setup('https://mixed.example.com/h');
    const res = await deliverOne(db, deliveryId, opts({ resolve: async () => ['8.8.8.8', '::ffff:127.0.0.1'] }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res?.attempt.error).toContain('refused');
  });
  it('refuses an IP-literal URL stored before the guard existed', async () => {
    setup('http://169.254.169.254/');
    const resolve = vi.fn(async () => ['8.8.8.8']);
    const res = await deliverOne(db, deliveryId, opts({ resolve }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res?.attempt.error).toContain('refused');
  });
  it('delivers when every answer is public', async () => {
    setup('https://ok.example.com/h');
    const res = await deliverOne(db, deliveryId, opts({ resolve: async () => ['8.8.8.8', '2606:4700::1'] }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res?.delivery.status).toBe('succeeded');
  });
  it('does not follow a redirect to a private target', async () => {
    setup('https://ok.example.com/h');
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
    );
    const res = await deliverOne(db, deliveryId, opts({ resolve: async () => ['8.8.8.8'] }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
    expect(res?.attempt.error).toBe('HTTP 302');
  });
  it('env flag bypasses the DNS check', async () => {
    vi.stubEnv('TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS', '1');
    setup('http://localhost:9/h');
    const res = await deliverOne(db, deliveryId, opts({ resolve: async () => ['127.0.0.1'] }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res?.delivery.status).toBe('succeeded');
  });

  it('ping records the refusal as a failed attempt', async () => {
    vi.stubEnv('TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS', '1');
    const app = createApp(openDb(':memory:'), { secretKey: TEST_KEY, webhookFetch: fetchMock, webhookResolve: async () => ['192.168.0.9'] });
    const created = await app.request('/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://rebind.example.com/h', event_types: ['incident.created'] }),
    });
    const { id } = (await created.json()) as { id: number };
    vi.stubEnv('TIDEPOOL_ALLOW_PRIVATE_WEBHOOKS', '0');
    const res = await app.request(`/webhooks/${id}/ping`, { method: 'POST' });
    const body = (await res.json()) as { delivery: { status: string }; attempt: { error: string } };
    expect(body.delivery.status).toBe('failed');
    expect(body.attempt.error).toContain('webhook target refused');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
