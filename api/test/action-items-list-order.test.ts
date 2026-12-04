import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;
let clock: Date;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (qs = '') => send('GET', `/action-items${qs}`);
const titles = async (res: Response) => (await json<{ title: string }[]>(res)).map((i) => i.title);
const add = (title: string, due: string) =>
  send('POST', `/postmortems/${pm}/action-items`, { title, owner_email: 'ann@example.io', due_date: due });

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  // created a, b, c at distinct times; due dates run opposite to creation order
  for (const [t, due] of [['a', '2026-07-03'], ['b', '2026-07-02'], ['c', '2026-07-01']] as const) {
    await add(t, due);
    clock = new Date(clock.getTime() + 1000);
  }
});

describe('GET /action-items ?order=', () => {
  it('asc is oldest first, desc is newest first', async () => {
    expect(await titles(await get('?order=asc'))).toEqual(['a', 'b', 'c']);
    expect(await titles(await get('?order=desc'))).toEqual(['c', 'b', 'a']);
  });

  it('no order keeps due_date, id', async () => {
    expect(await titles(await get())).toEqual(['c', 'b', 'a']);
  });

  it('ties on created_at break by id in both directions', async () => {
    await add('d', '2026-08-01');
    await add('e', '2026-08-02');
    expect(await titles(await get('?order=asc&since=2026-06-15T12:00:03Z'))).toEqual(['d', 'e']);
    expect(await titles(await get('?order=desc&since=2026-06-15T12:00:03Z'))).toEqual(['e', 'd']);
  });

  it('limit and status slice after ordering; X-Total-Count is pre-limit', async () => {
    const [first] = await json<{ id: number }[]>(await get('?order=asc'));
    await send('PATCH', `/action-items/${first!.id}`, { status: 'done' });
    const res = await get('?order=desc&status=open&limit=1');
    expect(await titles(res)).toEqual(['c']);
    expect(res.headers.get('X-Total-Count')).toBe('2');
    expect(await titles(await get('?order=asc&limit=2'))).toEqual(['a', 'b']);
  });

  it('ETag differs between asc and desc', async () => {
    const a = (await get('?order=asc')).headers.get('ETag');
    const d = (await get('?order=desc')).headers.get('ETag');
    expect(a).toBeTruthy();
    expect(a).not.toBe(d);
  });

  it.each(['bogus', '', 'ASC'])('order=%s is 400 naming order', async (v) => {
    const res = await get(`?order=${v}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Total-Count')).toBeNull();
    const body = await json<{ error: string; issues: { path?: unknown[] }[] }>(res);
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('order');
  });
});
