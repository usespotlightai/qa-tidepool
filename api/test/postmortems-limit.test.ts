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

describe('GET /postmortems ?limit=', () => {
  it('limit=1 returns only the newest postmortem', async () => {
    expect(await ids('?limit=1')).toEqual([created[2]]);
  });

  it('limit=100 equals the unlimited response', async () => {
    const all = await json<unknown[]>(await get());
    expect(all).toHaveLength(3);
    expect(await json<unknown[]>(await get('?limit=100'))).toEqual(all);
  });

  it.each(['0', '101', 'abc', '1.5', ''])('limit=%s is 400 naming the bounds', async (n) => {
    const res = await get(`?limit=${n}`);
    expect(res.status).toBe(400);
    const body = await json<{ error: string; issues: unknown[] }>(res);
    expect(body.error).toBe('invalid request');
    if (n === '0' || n === '101' || n === '') expect(JSON.stringify(body.issues)).toContain('between 1 and 100');
  });

  it('caps after filtering', async () => {
    await send('PATCH', `/postmortems/${created[0]}`, { summary: 's', impact: 'i', root_cause: 'r' });
    await send('POST', `/postmortems/${created[0]}/submit`);
    expect(await ids('?state=draft&limit=1')).toEqual([created[2]]);
    expect(await ids('?state=in_review&limit=2')).toEqual([created[0]]);
  });
});
