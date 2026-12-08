import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let withPm: number;
let withoutPm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (id: number | string) => send('GET', `/incidents/${id}/postmortem`);

// Built once: every test only reads.
beforeAll(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const resolved = async () => {
    const id = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${id}/acknowledge`);
    await send('POST', `/incidents/${id}/resolve`);
    return id;
  };
  withPm = await resolved();
  withoutPm = await resolved();
  await send('POST', `/incidents/${withPm}/postmortem`);
});

describe('GET /incidents/:id/postmortem X-Content-Type-Options', () => {
  it('sends nosniff on 200', async () => {
    const res = await get(withPm);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 404 for an incident without a postmortem', async () => {
    const res = await get(withoutPm);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each([999999, 'abc'])('sends nosniff on a 404 for incident %s', async (id) => {
    const res = await get(id);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
