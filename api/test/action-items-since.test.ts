import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type ActionItemRow, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let clock: Date;
const pms: number[] = [];

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const add = async (pmIdx: number, at: string) => {
  clock = new Date(at);
  const res = await send('POST', `/postmortems/${pms[pmIdx]}/action-items`, {
    title: 'item',
    owner_email: 'ann@example.io',
    due_date: '2026-07-01',
  });
  return (await json<{ id: number }>(res)).id;
};
const ids = async (qs: string, pm = 0) =>
  (await json<ActionItemRow[]>(await send('GET', `/postmortems/${pms[pm]}/action-items${qs}`))).map((i) => i.id);

let a: number, b: number, c: number, other: number;

beforeEach(async () => {
  db = openDb(':memory:');
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(db, { now: () => clock });
  pms.length = 0;
  for (const name of ['checkout', 'search']) {
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: 'platform' }))).id;
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    pms.push((await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id);
  }
  a = await add(0, '2026-06-15T10:00:00.000Z');
  b = await add(0, '2026-06-15T11:00:00.000Z');
  c = await add(0, '2026-06-15T12:00:00.000Z');
  other = await add(1, '2026-06-15T12:30:00.000Z');
});

describe('GET /postmortems/:id/action-items?since=', () => {
  it('returns all of the postmortem items when since is omitted', async () => {
    expect(await ids('')).toEqual([a, b, c]);
  });

  it('includes an item created exactly at since and excludes one 1 ms earlier', async () => {
    expect(await ids('?since=2026-06-15T11:00:00.000Z')).toEqual([b, c]);
    expect(await ids('?since=2026-06-15T11:00:00.001Z')).toEqual([c]);
  });

  it('treats an offset as the same instant in UTC', async () => {
    expect(await ids('?since=2026-06-15T13:00:00%2B02:00')).toEqual([b, c]);
    expect(await ids('?since=2026-06-15T09:00:00-02:00')).toEqual([b, c]);
  });

  it('returns [] with 200 when since is after every item', async () => {
    const res = await send('GET', `/postmortems/${pms[0]}/action-items?since=2030-01-01T00:00:00Z`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('never returns items of another postmortem', async () => {
    expect(await ids('?since=2026-06-15T00:00:00Z')).not.toContain(other);
    expect(await ids('?since=2026-06-15T00:00:00Z', 1)).toEqual([other]);
  });

  it.each(['yesterday', '2026-06-15', '', '2026-13-40T00:00:00Z'])('400 naming since for %j', async (v) => {
    const res = await send('GET', `/postmortems/${pms[0]}/action-items?since=${v}`);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('since');
  });

  it('404 for an unknown postmortem; a bad since on one is 400 first', async () => {
    expect((await send('GET', '/postmortems/9999/action-items?since=2026-06-15T00:00:00Z')).status).toBe(404);
    expect((await send('GET', '/postmortems/9999/action-items?since=nope')).status).toBe(400);
  });

  it('leaves the postmortem detail action_items unfiltered', async () => {
    const pm = await json<{ action_items: { id: number }[] }>(await send('GET', `/postmortems/${pms[0]}`));
    expect(pm.action_items.map((i) => i.id)).toEqual([a, b, c]);
  });
});
