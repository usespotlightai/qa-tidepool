import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let clock: Date;
let created: number[];

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (qs = '') => send('GET', `/postmortems${qs}`);
const ids = async (qs = '') => (await json<{ id: number }[]>(await get(qs))).map((p) => p.id);

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  created = [];
  for (let n = 0; n < 3; n++) {
    clock = new Date(clock.getTime() + 60_000);
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    created.push((await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id);
  }
});

const get2 = async (qs: string) => {
  const res = await get(qs);
  return { res, list: (await json<{ id: number }[]>(res.clone())).map((p) => p.id) };
};

describe('GET /postmortems ?offset=', () => {
  it('offset=0 equals no offset', async () => {
    expect(await ids('?offset=0')).toEqual(await ids());
  });

  it('offset=1 drops the newest, in desc and asc order', async () => {
    expect(await ids('?offset=1')).toEqual([created[1], created[0]]);
    expect(await ids('?offset=1&order=asc')).toEqual([created[1], created[2]]);
  });

  it('offset=10000 is 200 [] with the full total', async () => {
    const res = await get('?offset=10000');
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('offset=10001 is 400 naming offset and the bounds', async () => {
    const res = await get('?offset=10001');
    expect(res.status).toBe(400);
    const body = await json<{ issues: { path: unknown[]; message: string }[] }>(res);
    expect(body.issues[0]?.path[0]).toBe('offset');
    expect(body.issues[0]?.message).toContain('0');
    expect(body.issues[0]?.message).toContain('10000');
    expect(res.headers.get('etag')).toBeNull();
  });

  it.each(['-1', 'abc', '1.5', ''])('offset=%s is 400', async (n) => {
    expect((await get(`?offset=${n}`)).status).toBe(400);
  });

  it('a repeated offset is 400', async () => {
    expect((await get('?offset=1&offset=2')).status).toBe(400);
  });

  it('offset=1&limit=1 returns the second item; total is 3', async () => {
    const { res, list } = await get2('?offset=1&limit=1');
    expect(list).toEqual([created[1]]);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('applies after filtering', async () => {
    await send('PATCH', `/postmortems/${created[0]}`, { summary: 's', impact: 'i', root_cause: 'r' });
    await send('POST', `/postmortems/${created[0]}/submit`);
    const { res, list } = await get2('?state=draft&offset=1');
    expect(list).toEqual([created[1]]);
    expect(res.headers.get('x-total-count')).toBe('2');
    expect(await ids('?since=2026-06-15T12:02:00Z&offset=1')).toEqual([created[1]]);
  });

  it('a matching If-None-Match still gets 304', async () => {
    const first = await get('?offset=1');
    const etag = first.headers.get('etag') as string;
    const res = await app.request('/postmortems?offset=1', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
  });
});
