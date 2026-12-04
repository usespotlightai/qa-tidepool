import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let pm: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const add = (due: string) =>
  send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: due });
const due = async (qs = '') =>
  (await json<{ due_date: string }[]>(await send('GET', `/postmortems/${pm}/action-items${qs}`))).map((i) => i.due_date);

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await add('2026-07-03');
  await add('2026-07-01');
  await add('2026-07-02');
});

describe('GET /postmortems/:id/action-items?offset=', () => {
  it('offset=0 equals no offset', async () => {
    expect(await due('?offset=0')).toEqual(await due());
    expect(await due('?offset=0')).toHaveLength(3);
  });

  it('offset=1 drops the first item in the default order', async () => {
    expect(await due('?offset=1')).toEqual(['2026-07-02', '2026-07-03']);
  });

  it('offset=10000 returns [] with the total intact', async () => {
    const res = await send('GET', `/postmortems/${pm}/action-items?offset=10000`);
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toEqual([]);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it.each(['10001', '-1', 'abc', '1.5', ''])('400 on ?offset=%s naming the bounds', async (v) => {
    const res = await send('GET', `/postmortems/${pm}/action-items?offset=${v}`);
    expect(res.status).toBe(400);
    const body = await json<{ error: string; issues: { path: (string | number)[]; message: string }[] }>(res);
    expect(body.error).toBe('invalid request');
    expect(body.issues.find((i) => i.path[0] === 'offset')?.message).toContain('0 and 10000');
  });

  it('validates before the 404 for an unknown postmortem', async () => {
    expect((await send('GET', '/postmortems/9999/action-items?offset=10001')).status).toBe(400);
  });

  it('applies before limit', async () => {
    expect(await due('?offset=1&limit=1')).toEqual(['2026-07-02']);
  });

  it('skips in the requested order', async () => {
    expect(await due('?order=desc&offset=1')).toEqual(['2026-07-01', '2026-07-03']);
  });

  it('still answers 304 for a matching ETag', async () => {
    const path = `/postmortems/${pm}/action-items?offset=1`;
    const etag = (await send('GET', path)).headers.get('ETag') as string;
    const res = await send('GET', path, undefined, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });
});
