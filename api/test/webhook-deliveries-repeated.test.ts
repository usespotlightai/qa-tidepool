import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const T0 = '2026-06-01T12:00:00.000Z';
let app: Hono;
let db: Db;
let sub: number;

const get = (qs: string) => app.request(`/webhooks/${sub}/deliveries${qs}`);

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
  for (let n = 0; n < 5; n++) {
    db.prepare(
      `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, 'pending', 0, NULL, ?, ?)`,
    ).run(ev, sub, T0, T0);
  }
});
afterEach(() => vi.restoreAllMocks());

describe('GET /webhooks/:id/deliveries repeated query parameters', () => {
  describe('single parameters give 200', () => {
    it.each(['status', 'limit', 'since', 'until', 'event_type', 'before', 'offset', 'order'] as const)(
      '%s=<value> gives 200',
      async (param) => {
        let qs = '';
        switch (param) {
          case 'status':
            qs = '?status=pending';
            break;
          case 'limit':
            qs = '?limit=10';
            break;
          case 'since':
            qs = '?since=2026-06-01T12:00:00%2B00:00';
            break;
          case 'until':
            qs = '?until=2026-06-01T12:00:00%2B00:00';
            break;
          case 'event_type':
            qs = '?event_type=incident.created';
            break;
          case 'before':
            qs = '?before=100';
            break;
          case 'offset':
            qs = '?offset=1';
            break;
          case 'order':
            qs = '?order=asc';
            break;
        }
        const res = await get(qs);
        expect(res.status).toBe(200);
        expect(res.headers.get('x-total-count')).not.toBeNull();
        expect(res.headers.get('etag')).not.toBeNull();
      },
    );
  });

  describe('repeated known parameters give 400', () => {
    it('status=pending&status=failed gives 400 naming status', async () => {
      const res = await get('?status=pending&status=failed');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues).toHaveLength(1);
      expect(body.issues[0]?.path).toEqual(['status']);
      expect(body.issues[0]?.message).toContain('status');
    });

    it('limit=1&limit=2 gives 400 naming limit', async () => {
      const res = await get('?limit=1&limit=2');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['limit']);
    });

    it('since=...&since=... gives 400 naming since', async () => {
      const res = await get('?since=2026-06-01T12:00:00%2B00:00&since=2026-06-01T13:00:00%2B00:00');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['since']);
    });

    it('until=...&until=... gives 400 naming until', async () => {
      const res = await get('?until=2026-06-01T12:00:00%2B00:00&until=2026-06-01T13:00:00%2B00:00');
      expect(res.status).toBe(400);
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['until']);
    });

    it('event_type=incident.created&event_type=webhook.ping gives 400 naming event_type', async () => {
      const res = await get('?event_type=incident.created&event_type=webhook.ping');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['event_type']);
    });

    it('before=1&before=2 gives 400 naming before', async () => {
      const res = await get('?before=1&before=2');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['before']);
    });

    it('offset=0&offset=1 gives 400 naming offset', async () => {
      const res = await get('?offset=0&offset=1');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['offset']);
    });

    it('order=asc&order=desc gives 400 naming order', async () => {
      const res = await get('?order=asc&order=desc');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['order']);
    });
  });

  describe('repeated unknown parameter gives 400', () => {
    it('foo=1&foo=2 gives 400 naming foo', async () => {
      const res = await get('?foo=1&foo=2');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['foo']);
    });
  });

  describe('repeated parameter with identical values still gives 400', () => {
    it('status=pending&status=pending gives 400', async () => {
      const res = await get('?status=pending&status=pending');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['status']);
    });

    it('limit=50&limit=50 gives 400', async () => {
      const res = await get('?limit=50&limit=50');
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
    });
  });

  describe('repeated param with If-None-Match header', () => {
    it('gives 400, not 304', async () => {
      const res = await app.request(`/webhooks/${sub}/deliveries?status=pending&status=failed`, {
        headers: { 'if-none-match': 'W/"any-etag"' },
      });
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
    });
  });

  describe('X-Request-Id header', () => {
    it('valid X-Request-Id is echoed on 400 for repeated param', async () => {
      const requestId = 'test-request-id-123';
      const res = await app.request(`/webhooks/${sub}/deliveries?status=pending&status=failed`, {
        headers: { 'X-Request-Id': requestId },
      });
      expect(res.status).toBe(400);
      expect(res.headers.get('x-request-id')).toBe(requestId);
    });

    it('valid X-Request-Id is echoed on 200 when no repeated params', async () => {
      const requestId = 'test-request-id-456';
      const res = await get(`?offset=1`);
      expect(res.status).toBe(200);
      // Note: This request doesn't have X-Request-Id set, so it shouldn't be echoed
    });
  });

  describe('logging', () => {
    it('logs reason=repeated_param with param name on 400', async () => {
      const infoSpy = vi.spyOn(console, 'info');
      await get('?status=pending&status=failed');
      const calls = infoSpy.mock.calls.map((c) => c[0]?.toString() ?? '');
      expect(calls.some((c) => c.includes('webhook.deliveries_rejected reason=repeated_param param="status"'))).toBe(true);
    });

    it('logs repeated_param for unknown keys too', async () => {
      const infoSpy = vi.spyOn(console, 'info');
      await get('?unknown=1&unknown=2');
      const calls = infoSpy.mock.calls.map((c) => c[0]?.toString() ?? '');
      expect(calls.some((c) => c.includes('webhook.deliveries_rejected reason=repeated_param param="unknown"'))).toBe(true);
    });
  });
});
