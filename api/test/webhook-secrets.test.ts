import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { signBody, deliverOne } from '../src/webhook-delivery.js';
import { pingEventData, recordEvent } from '../src/webhook-events.js';
import {
  assertKeyForExistingWebhooks,
  createSecretBox,
  migrateWebhookSecrets,
  parseKey,
  parsePreviousKey,
  assertPreviousKeyConfig,
  reencryptSecrets,
} from '../src/webhook-secrets.js';
import { TEST_KEY, testSecrets } from './secret-key.js';
import { loadChannelsForTeam } from '../src/notification-channels.js';
import { tmpDbDir } from './support/tmp-db.js';

let db0: Db;
const PLAIN = 'super-secret-value-123';
const OTHER_KEY = Buffer.alloc(32, 9);

describe('SecretBox', () => {
  it('round trips and uses a random IV', () => {
    const a = testSecrets.encrypt(PLAIN);
    const b = testSecrets.encrypt(PLAIN);
    expect(a).toMatch(/^enc:v1:[^:]+:[^:]+:[^:]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PLAIN);
    expect(testSecrets.decrypt(a)).toBe(PLAIN);
  });

  it('fails on a tampered tag or ciphertext', () => {
    const [, , iv, tag, ct] = testSecrets.encrypt(PLAIN).split(':') as [string, string, string, string, string];
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] = buf[0]! ^ 1;
      return buf.toString('base64');
    };
    expect(() => testSecrets.decrypt(`enc:v1:${iv}:${flip(tag)}:${ct}`)).toThrow();
    expect(() => testSecrets.decrypt(`enc:v1:${iv}:${tag}:${flip(ct)}`)).toThrow();
  });

  it('fails with the wrong key', () => {
    expect(() => createSecretBox(OTHER_KEY).decrypt(testSecrets.encrypt(PLAIN))).toThrow();
  });

  it('accepts legacy plaintext on decrypt, and refuses to encrypt without a key', () => {
    expect(testSecrets.decrypt('legacy-plaintext-secret')).toBe('legacy-plaintext-secret');
    const none = createSecretBox(null);
    expect(none.decrypt('legacy-plaintext-secret')).toBe('legacy-plaintext-secret');
    expect(() => none.encrypt(PLAIN)).toThrow(/TIDEPOOL_SECRET_KEY/);
    expect(() => none.decrypt(testSecrets.encrypt(PLAIN))).toThrow(/TIDEPOOL_SECRET_KEY/);
  });
});

describe('parseKey', () => {
  it('accepts hex, base64 and url-safe base64', () => {
    const key = Buffer.from(Array.from({ length: 32 }, (_, i) => 250 - i));
    expect(parseKey(key.toString('hex')).equals(key)).toBe(true);
    expect(parseKey(key.toString('base64')).equals(key)).toBe(true);
    expect(parseKey(key.toString('base64url')).equals(key)).toBe(true);
  });
  it('rejects missing, wrong length and garbage, without echoing the value', () => {
    expect(() => parseKey(undefined)).toThrow(/TIDEPOOL_SECRET_KEY/);
    expect(() => parseKey('abcd')).toThrow(/32 bytes/);
    expect(() => parseKey(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
    expect(() => parseKey('not a key!!')).toThrow(/32 bytes/);
    try {
      parseKey('wrong-key-value-xyz');
    } catch (e) {
      expect(String(e)).not.toContain('wrong-key-value-xyz');
    }
  });
});

const seedPlain = (db: Db, secret: string, url = 'http://localhost:9/h') =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, description, created_at, updated_at)
         VALUES (?, ?, '["webhook.ping"]', NULL, 0, '', 't', 't')`,
      )
      .run(url, secret).lastInsertRowid,
  );
const addDelivery = (subId: number): number => {
  const at = new Date(Date.now() - 1000).toISOString();
  const { event } = recordEvent(db0, { type: 'webhook.ping', service_id: null, data: pingEventData(subId) }, new Date());
  return Number(
    db0
      .prepare(
        `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, 'pending', 0, ?, ?, ?)`,
      )
      .run(event.id, subId, at, at, at).lastInsertRowid,
  );
};
const stored = (db: Db, id: number) =>
  (db.prepare('SELECT secret FROM webhook_subscriptions WHERE id = ?').get(id) as { secret: string }).secret;

describe('migration', () => {
  it('encrypts plaintext rows once, skips encrypted rows, and is idempotent', () => {
    const db = openDb(':memory:');
    const a = seedPlain(db, 'plaintext-secret-aaaa');
    const b = seedPlain(db, 'plaintext-secret-bbbb');
    const already = testSecrets.encrypt('already-encrypted-cccc');
    const c = seedPlain(db, already);
    expect(migrateWebhookSecrets(db, testSecrets)).toBe(2);
    expect(migrateWebhookSecrets(db, testSecrets)).toBe(0);
    expect(stored(db, c)).toBe(already);
    expect(stored(db, a)).toMatch(/^enc:v1:/);
    expect(testSecrets.decrypt(stored(db, a))).toBe('plaintext-secret-aaaa');
    expect(testSecrets.decrypt(stored(db, b))).toBe('plaintext-secret-bbbb');
    expect(testSecrets.decrypt(stored(db, c))).toBe('already-encrypted-cccc');
  });

  it('refuses to start rule: webhooks without a key', () => {
    const db = openDb(':memory:');
    expect(() => assertKeyForExistingWebhooks(db, null)).not.toThrow();
    seedPlain(db, 'plaintext-secret-aaaa');
    expect(() => assertKeyForExistingWebhooks(db, null)).toThrow(/TIDEPOOL_SECRET_KEY/);
    expect(() => assertKeyForExistingWebhooks(db, TEST_KEY)).not.toThrow();
  });
});

describe('through the API', () => {
  let dir: string;
  let db: Db;
  beforeEach(() => {
    dir = tmpDbDir('tidepool-secrets-');
    db = openDb(join(dir, 'test.sqlite'));
    db0 = db;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  const json = (method: string, path: string, body?: unknown) => ({
    method,
    path,
    init: { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined },
  });

  it('stores ciphertext only, returns the secret just on create and rotate', async () => {
    const app = createApp(db, { secretKey: TEST_KEY });
    const call = async (m: string, p: string, b?: unknown) => {
      const r = json(m, p, b);
      return app.request(r.path, r.init);
    };
    const created = (await (await call('POST', '/webhooks', { url: 'http://localhost:9/h', event_types: ['incident.created'], secret: PLAIN })).json()) as Record<string, unknown>;
    expect(created.secret).toBe(PLAIN);
    const id = created.id as number;
    expect(stored(db, id)).toMatch(/^enc:v1:/);
    const got = (await (await call('GET', `/webhooks/${id}`)).json()) as Record<string, unknown>;
    expect(got.secret).toBeUndefined();
    expect(got.secret_set).toBe(true);
    const patched = (await (await call('PATCH', `/webhooks/${id}`, { description: 'x' })).json()) as Record<string, unknown>;
    expect(patched.secret).toBeUndefined();
    expect(testSecrets.decrypt(stored(db, id))).toBe(PLAIN);
    const rotated = (await (await call('PATCH', `/webhooks/${id}`, { secret: 'rotated-secret-value-1' })).json()) as Record<string, unknown>;
    expect(rotated.secret).toBe('rotated-secret-value-1');
    expect(testSecrets.decrypt(stored(db, id))).toBe('rotated-secret-value-1');

    db.pragma('wal_checkpoint(TRUNCATE)');
    for (const f of readdirSync(dir)) {
      const bytes = readFileSync(join(dir, f));
      expect(bytes.includes(PLAIN)).toBe(false);
      expect(bytes.includes('rotated-secret-value-1')).toBe(false);
    }
  });

  it('returns 503 on create and rotate without a key, other routes still work', async () => {
    const app = createApp(db);
    const r = json('POST', '/webhooks', { url: 'http://localhost:9/h', event_types: ['incident.created'] });
    const res = await app.request(r.path, r.init);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'TIDEPOOL_SECRET_KEY is not set; cannot store webhook secrets' });
    expect((await app.request('/webhooks')).status).toBe(200);
  });

  it('signs with the decrypted secret, identical to the plaintext signature; legacy rows still sign', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
    const sig = async (stored_: string) => {
      const id = seedPlain(db, stored_);
      const mine = { id: addDelivery(id) };
      fetchMock.mockClear();
      const res = await deliverOne(db, mine.id, {
        now: () => new Date(Date.now() + 1000),
        fetch: fetchMock,
        timeoutMs: 1000,
        maxAttempts: 1,
        secrets: testSecrets,
      });
      expect(res?.delivery.status).toBe('succeeded');
      const init = fetchMock.mock.calls[0]![1]!;
      expect((init.headers as Record<string, string>)['X-Tidepool-Signature']).toBe(signBody(PLAIN, init.body as string));
    };
    await sig(PLAIN); // legacy plaintext
    await sig(testSecrets.encrypt(PLAIN)); // encrypted
  });

  it('records a failed attempt when the key is wrong', async () => {
    const id = seedPlain(db, testSecrets.encrypt(PLAIN));
    const deliveryId = addDelivery(id);
    const fetchMock = vi.fn<typeof fetch>();
    const res = await deliverOne(db, deliveryId, {
      now: () => new Date(Date.now() + 1000),
      fetch: fetchMock,
      timeoutMs: 1000,
      maxAttempts: 1,
      secrets: createSecretBox(OTHER_KEY),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res?.attempt.succeeded).toBe(0);
    expect(res?.attempt.error).toBeTruthy();
    expect(JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)).toContain('webhook.secret_decrypt_failed');
  });
});

describe('key rotation', () => {
  const oldBox = createSecretBox(OTHER_KEY);
  const rotated = createSecretBox(TEST_KEY, OTHER_KEY);
  const slackRow = (db: Db, url: string) =>
    Number(
      db
        .prepare("INSERT INTO notification_channels (team, kind, name, webhook_url, created_at, updated_at) VALUES ('pay', 'slack', 'n', ?, 't', 't')")
        .run(url).lastInsertRowid,
    );
  const slackStored = (db: Db, id: number) =>
    (db.prepare('SELECT webhook_url FROM notification_channels WHERE id = ?').get(id) as { webhook_url: string }).webhook_url;

  it('decrypts with the previous key, but not with an unknown one', () => {
    expect(rotated.decrypt(oldBox.encrypt(PLAIN))).toBe(PLAIN);
    expect(rotated.decrypt(testSecrets.encrypt(PLAIN))).toBe(PLAIN);
    expect(() => createSecretBox(Buffer.alloc(32, 1), Buffer.alloc(32, 2)).decrypt(oldBox.encrypt(PLAIN))).toThrow();
    expect(() => testSecrets.decrypt(oldBox.encrypt(PLAIN))).toThrow();
  });

  it('rewrites rows under the previous key and plaintext, then rewrites 0', () => {
    const db = openDb(':memory:');
    const w = seedPlain(db, oldBox.encrypt('webhook-secret-aaaa'));
    const current = testSecrets.encrypt('webhook-secret-bbbb');
    const cur = seedPlain(db, current);
    const s = slackRow(db, oldBox.encrypt('https://hooks.slack.test/x'));
    const sp = slackRow(db, 'https://hooks.slack.test/plain');
    expect(reencryptSecrets(db, rotated)).toEqual({ rewritten: 3, failed: 0 });
    expect(testSecrets.decrypt(stored(db, w))).toBe('webhook-secret-aaaa');
    expect(stored(db, cur)).toBe(current);
    expect(testSecrets.decrypt(slackStored(db, s))).toBe('https://hooks.slack.test/x');
    expect(testSecrets.decrypt(slackStored(db, sp))).toBe('https://hooks.slack.test/plain');
    expect(loadChannelsForTeam(db, testSecrets, 'pay').map((c) => (c.kind === 'slack' ? c.webhook_url : ''))).toEqual([
      'https://hooks.slack.test/x',
      'https://hooks.slack.test/plain',
    ]);
    expect(reencryptSecrets(db, rotated)).toEqual({ rewritten: 0, failed: 0 });
  });

  it('counts and skips rows readable under neither key', () => {
    const db = openDb(':memory:');
    const bad = createSecretBox(Buffer.alloc(32, 3)).encrypt('lost-secret-value');
    const id = seedPlain(db, bad);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(reencryptSecrets(db, rotated)).toEqual({ rewritten: 0, failed: 1 });
    expect(stored(db, id)).toBe(bad);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('secrets.reencrypt_failed'));
    expect(err.mock.calls.join()).not.toContain('lost-secret');
    err.mockRestore();
  });

  it('signs deliveries identically after rotation', () => {
    const body = '{"a":1}';
    const before = signBody(oldBox.decrypt(oldBox.encrypt(PLAIN)), body);
    expect(signBody(rotated.decrypt(oldBox.encrypt(PLAIN)), body)).toBe(before);
  });

  it('parses the previous key and checks the startup rule', () => {
    expect(parsePreviousKey(undefined)).toBeNull();
    expect(parsePreviousKey('  ')).toBeNull();
    expect(parsePreviousKey(OTHER_KEY.toString('hex'))?.equals(OTHER_KEY)).toBe(true);
    expect(() => parsePreviousKey('short')).toThrow(/TIDEPOOL_SECRET_KEY_PREVIOUS must/);
    expect(() => assertPreviousKeyConfig(null, OTHER_KEY)).toThrow(/PREVIOUS/);
    expect(() => assertPreviousKeyConfig(TEST_KEY, OTHER_KEY)).not.toThrow();
    expect(() => assertPreviousKeyConfig(null, null)).not.toThrow();
  });
});
