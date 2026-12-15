import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown, type = 'application/json') =>
  app.request(path, {
    method,
    headers: { 'content-type': type },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const valid = { title: 'Add alert', owner_email: 'ann@example.io', due_date: '2026-03-01' };
const post = (body: unknown = valid, id: number = pm, type = 'application/json') =>
  send('POST', `/postmortems/${id}/action-items`, body, type);

beforeEach(async () => {
  let tick = 0;
  app = createApp(openDb(':memory:'), { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const inc = ((await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as { id: number }).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = ((await (await send('POST', `/incidents/${inc}/postmortem`)).json()) as { id: number }).id;
});

describe('POST /postmortems/:id/action-items Location', () => {
  it('sends Location with the 201 and it resolves to the item', async () => {
    const res = await post();
    const body = (await res.json()) as { id: number };
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/action-items/${body.id}`);
    const got = await send('GET', res.headers.get('location')!);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { id: number }).id).toBe(body.id);
  });

  it('sends no Location on error responses', async () => {
    const missing = await post(valid, 99999);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('location')).toBeNull();
    const wrongType = await post(valid, pm, 'text/plain');
    expect(wrongType.status).toBe(415);
    expect(wrongType.headers.get('location')).toBeNull();
    const bad = await post({ ...valid, title: '' });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
  });
});
