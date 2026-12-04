import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
});

describe('GET /postmortems/:id/action-items query parameters', () => {
  it('accepts known parameters', async () => {
    expect((await send('GET', `/postmortems/${pm}/action-items?limit=1`)).status).toBe(200);
    expect((await send('GET', `/postmortems/${pm}/action-items?since=2026-06-01T00:00:00Z`)).status).toBe(200);
  });

  it('rejects an unknown parameter naming it', async () => {
    const res = await send('GET', `/postmortems/${pm}/action-items?bogus=1`);
    expect(res.status).toBe(400);
    const body = await json<{ error: string }>(res);
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body)).toContain('bogus');
  });

  it('rejects an unknown parameter next to a known one', async () => {
    expect((await send('GET', `/postmortems/${pm}/action-items?limit=1&bogus=1`)).status).toBe(400);
  });

  it('answers 400 before 404 for an unknown postmortem', async () => {
    expect((await send('GET', `/postmortems/9999/action-items?bogus=1`)).status).toBe(400);
  });
});
