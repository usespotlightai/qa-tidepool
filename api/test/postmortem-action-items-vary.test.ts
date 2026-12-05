import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (qs = '', id: number | string = pm, headers: Record<string, string> = {}) =>
  send('GET', `/postmortems/${id}/action-items${qs}`, undefined, headers);

// Built once: every test only reads.
beforeAll(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' });
});

describe('GET /postmortems/:id/action-items Vary', () => {
  it('sends Vary: Accept-Encoding on 200', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list('', pm, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });
});
