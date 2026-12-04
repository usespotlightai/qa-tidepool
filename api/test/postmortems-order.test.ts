import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let clock: Date;
let created: number[];
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (qs = '', headers: Record<string, string> = {}) => send('GET', `/postmortems${qs}`, undefined, headers);
const ids = async (qs = '') => (await json<{ id: number }[]>(await get(qs))).map((p) => p.id);

const makePostmortem = async (): Promise<number> => {
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  return (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
};

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  created = [];
  for (let n = 0; n < 3; n++) {
    clock = new Date(clock.getTime() + 60_000);
    created.push(await makePostmortem());
  }
});

describe('GET /postmortems ?order=', () => {
  it('asc is creation order', async () => {
    expect(await ids('?order=asc')).toEqual(created);
  });

  it('desc is reversed, and is the default', async () => {
    expect(await ids('?order=desc')).toEqual([...created].reverse());
    expect(await json<unknown[]>(await get())).toEqual(await json<unknown[]>(await get('?order=desc')));
  });

  it('limit applies after ordering', async () => {
    expect(await ids('?order=asc&limit=1')).toEqual([created[0]]);
    expect(await ids('?order=desc&limit=1')).toEqual([created[2]]);
  });

  it('combines with a state filter', async () => {
    await send('PATCH', `/postmortems/${created[1]}`, { summary: 's', impact: 'i', root_cause: 'r' });
    await send('POST', `/postmortems/${created[1]}/submit`);
    expect(await ids('?state=draft&order=asc')).toEqual([created[0], created[2]]);
  });

  it('breaks created_at ties by id in the chosen direction', async () => {
    const a = await makePostmortem();
    const b = await makePostmortem();
    const tied = [a, b];
    expect((await ids('?order=asc')).slice(-2)).toEqual(tied);
    expect((await ids('?order=desc')).slice(0, 2)).toEqual([b, a]);
  });

  it.each(['ASC', 'up', ''])('order=%j is 400 naming order, with no-store', async (v) => {
    const res = await get(`?order=${v}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json<{ error: string; issues: unknown[] }>(res);
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('order');
  });

  it('answers a matching If-None-Match with 304', async () => {
    const first = await get('?order=asc');
    const etag = first.headers.get('etag') ?? '';
    expect(etag).not.toBe('');
    const res = await get('?order=asc', { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
    expect((await get('?order=desc')).headers.get('etag')).not.toBe(etag);
  });
});
