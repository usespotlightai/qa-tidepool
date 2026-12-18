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
const add = async (due: string) =>
  (await json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: due }))).id;
const get = (qs = '') => send('GET', `/postmortems/${pm}/action-items${qs}`);
const dues = async (qs = '') => (await json<{ due_date: string }[]>(await get(qs))).map((i) => i.due_date);

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await add('2026-07-01');
  const doneId = await add('2026-07-02');
  await add('2026-07-03');
  await send('PATCH', `/action-items/${doneId}`, { status: 'done' });
});

describe('GET /postmortems/:id/action-items?status=', () => {
  it('status=open returns only open items with the filtered total', async () => {
    const res = await get('?status=open');
    expect(res.status).toBe(200);
    expect((await json<{ due_date: string }[]>(res)).map((i) => i.due_date)).toEqual(['2026-07-01', '2026-07-03']);
    expect(res.headers.get('X-Total-Count')).toBe('2');
  });

  it('status=done returns only done items', async () => {
    const res = await get('?status=done');
    expect((await json<{ due_date: string }[]>(res)).map((i) => i.due_date)).toEqual(['2026-07-02']);
    expect(res.headers.get('X-Total-Count')).toBe('1');
  });

  it('the total stays pre-limit and combines with order and offset', async () => {
    const res = await get('?status=open&limit=1');
    expect(await json<unknown[]>(res)).toHaveLength(1);
    expect(res.headers.get('X-Total-Count')).toBe('2');
    expect(await dues('?status=open&order=desc&offset=1')).toEqual(['2026-07-01']);
    expect(await dues('?status=open&since=2099-01-01T00:00:00%2B00:00')).toEqual([]);
  });

  it('without status all items are returned', async () => {
    const res = await get();
    expect(await json<unknown[]>(res)).toHaveLength(3);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it.each(['?status=bogus', '?status=', '?status=OPEN', '?status=open&status=done'])('%s is a 400', async (qs) => {
    expect((await get(qs)).status).toBe(400);
  });

  it('an unknown postmortem is still a 404', async () => {
    expect((await send('GET', '/postmortems/99999/action-items?status=open')).status).toBe(404);
  });

  it('the ETag differs from the unfiltered one and HEAD matches GET', async () => {
    const all = await get();
    const open = await get('?status=open');
    expect(open.headers.get('ETag')).not.toBe(all.headers.get('ETag'));
    const head = await send('HEAD', `/postmortems/${pm}/action-items?status=open`);
    expect(head.status).toBe(200);
    expect(head.headers.get('ETag')).toBe(open.headers.get('ETag'));
    expect(head.headers.get('X-Total-Count')).toBe('2');
  });
});
