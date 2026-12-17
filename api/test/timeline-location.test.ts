import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let inc: number;

const send = (method: string, path: string, body?: unknown, type = 'application/json', headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': type, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const valid = { body: 'Rolled back the deploy' };
const post = (body: unknown = valid, id: number = inc, type = 'application/json', headers: Record<string, string> = {}) =>
  send('POST', `/incidents/${id}/timeline`, body, type, headers);

beforeEach(async () => {
  let tick = 0;
  app = createApp(openDb(':memory:'), { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  inc = ((await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as { id: number }).id;
});

describe('POST /incidents/:id/timeline Location', () => {
  it('sends Location with the 201 and it resolves to the timeline holding the note', async () => {
    const res = await post();
    const body = (await res.json()) as { id: number };
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/incidents/${inc}/timeline`);
    const got = await send('GET', res.headers.get('location')!);
    expect(got.status).toBe(200);
    const entries = (await got.json()) as { id: number; text: string }[];
    expect(entries.map((e) => e.id)).toContain(body.id);
  });

  it('sends no Location on error responses', async () => {
    const missing = await post(valid, 99999);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('location')).toBeNull();
    const wrongType = await post(valid, inc, 'text/plain');
    expect(wrongType.status).toBe(415);
    expect(wrongType.headers.get('location')).toBeNull();
    const bad = await post({ body: '' });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
    const longActor = await post(valid, inc, 'application/json', { 'X-Tidepool-User': 'a'.repeat(101) });
    expect(longActor.status).toBe(400);
    expect(longActor.headers.get('location')).toBeNull();
  });
});
