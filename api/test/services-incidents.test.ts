import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;
let other: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mkService = async (name: string): Promise<number> =>
  ((await (await send('POST', '/services', { name, owner_team: 't' })).json()) as { id: number }).id;

const mk = async (service_id: number): Promise<number> =>
  ((await (await send('POST', '/incidents', { service_id, title: 'x', severity: 'SEV3', responder: 'sam' })).json()) as { id: number }).id;

type Item = { id: number; status: string; tags: string[] };
const get = (qs = '', id: number | string = sid) => send('GET', `/services/${id}/incidents${qs}`);

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  sid = await mkService('checkout');
  other = await mkService('search');
});

describe('GET /services/:id/incidents', () => {
  it('returns all of the service incidents, newest first, excluding other services', async () => {
    const a = await mk(sid);
    await mk(other);
    const b = await mk(sid);
    const res = await get();
    expect(res.status).toBe(200);
    expect(((await res.json()) as Item[]).map((i) => i.id)).toEqual([b, a]);
  });

  it('filters by each status', async () => {
    const t = await mk(sid);
    const ack = await mk(sid);
    const res = await mk(sid);
    await send('POST', `/incidents/${ack}/acknowledge`);
    await send('POST', `/incidents/${res}/acknowledge`);
    await send('POST', `/incidents/${res}/resolve`);
    const ids = async (s: string) => ((await (await get(`?status=${s}`)).json()) as Item[]).map((i) => i.id);
    expect(await ids('triggered')).toEqual([t]);
    expect(await ids('acknowledged')).toEqual([ack]);
    expect(await ids('resolved')).toEqual([res]);
  });

  it('carries tags', async () => {
    const a = await mk(sid);
    await send('PUT', `/incidents/${a}/tags`, { tags: ['b', 'a'] });
    const rows = (await (await get()).json()) as Item[];
    expect(rows[0]?.tags).toEqual(['a', 'b']);
  });

  it.each(['?status=bogus', '?status=', '?status=TRIGGERED'])('%s is a 400 naming status', async (qs) => {
    const res = await get(qs);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('status');
  });

  it('404 names the service, before the query is validated', async () => {
    const res = await get('?status=bogus', 42);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'service 42 not found' });
    expect((await get('', 'abc')).status).toBe(404);
  });
});
