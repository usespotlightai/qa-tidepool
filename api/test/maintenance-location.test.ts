import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown, type = 'application/json') =>
  app.request(path, {
    method,
    headers: { 'content-type': type },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const window = (extra: Record<string, unknown> = {}) => ({
  title: 'db upgrade',
  starts_at: '2026-01-08T12:00:00Z',
  ends_at: '2026-01-08T13:00:00Z',
  ...extra,
});
const post = (extra: Record<string, unknown> = {}, id: number = svc) =>
  send('POST', `/services/${id}/maintenance`, window(extra));

beforeEach(async () => {
  const t = new Date('2026-01-07T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => t });
  svc = ((await (await send('POST', '/services', { name: 'checkout', owner_team: 'payments' })).json()) as {
    id: number;
  }).id;
});

describe('POST /services/:id/maintenance Location', () => {
  it('sends Location with the 201 and it resolves to the window', async () => {
    const res = await post();
    const body = (await res.json()) as { id: number; title: string; state: string };
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/maintenance/${body.id}`);
    expect(body.title).toBe('db upgrade');
    const got = await send('GET', res.headers.get('location')!);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { id: number }).id).toBe(body.id);
  });

  it('sends no Location on error responses', async () => {
    expect((await post({ starts_at: '2026-01-06T12:00:00Z' })).headers.get('location')).toBeNull();
    expect((await post({}, 99999)).headers.get('location')).toBeNull();
    expect((await send('POST', `/services/${svc}/maintenance`, window(), 'text/plain')).status).toBe(415);
    expect((await send('POST', `/services/${svc}/maintenance`, window(), 'text/plain')).headers.get('location')).toBeNull();
    expect((await post()).status).toBe(201);
    const clash = await post();
    expect(clash.status).toBe(409);
    expect(clash.headers.get('location')).toBeNull();
  });
});
