import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (extra: Record<string, unknown> = {}) =>
  send('POST', '/incidents', { service_id: svc, title: 'db down', severity: 'SEV1', ...extra });

beforeEach(async () => {
  const t = new Date('2026-01-07T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => t });
  svc = ((await (await send('POST', '/services', { name: 'checkout', owner_team: 'payments' })).json()) as {
    id: number;
  }).id;
});

describe('POST /incidents Location', () => {
  it('sends Location with the 201 and it resolves to the incident', async () => {
    const res = await post();
    const body = (await res.json()) as { id: number; severity_capped_from: unknown };
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/incidents/${body.id}`);
    expect('severity_capped_from' in body).toBe(true);
    const got = await send('GET', res.headers.get('location')!);
    expect(((await got.json()) as { id: number }).id).toBe(body.id);
  });

  it('sends no Location on a 400', async () => {
    const bad = await post({ service_id: 99999 });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
    const invalid = await send('POST', '/incidents', { title: '' });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('location')).toBeNull();
  });
});
