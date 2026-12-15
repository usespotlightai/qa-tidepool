import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { TEST_KEY } from './secret-key.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const valid = { url: 'https://example.com/hook', event_types: ['incident.created'] };

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z'), secretKey: TEST_KEY });
  svc = Number(db.prepare("INSERT INTO services (name, owner_team) VALUES ('api', 'ops')").run().lastInsertRowid);
});

describe('POST /webhooks Location', () => {
  it('sends Location with the 201 and it resolves to the subscription', async () => {
    const res = await call('POST', '/webhooks', valid);
    const body = (await res.json()) as { id: number };
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/webhooks/${body.id}`);
    const got = await call('GET', res.headers.get('location')!);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { id: number }).id).toBe(body.id);
  });

  it('sends no Location on error responses', async () => {
    const bad = await call('POST', '/webhooks', { url: 'nope' });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
    await call('POST', '/webhooks', { ...valid, service_id: svc });
    const dup = await call('POST', '/webhooks', { ...valid, service_id: svc });
    expect(dup.status).toBe(409);
    expect(dup.headers.get('location')).toBeNull();
    const unknown = await call('POST', '/webhooks', { ...valid, service_id: 99999 });
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get('location')).toBeNull();
  });
});
