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
const get = (qs = '', id: number = pm) => send('GET', `/postmortems/${id}/action-items${qs}`);

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  for (const due of ['2026-07-03', '2026-07-01', '2026-07-02']) {
    await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: due });
  }
});

describe('GET /postmortems/:id/action-items ?limit=', () => {
  it('limit=1 returns only the earliest-due item', async () => {
    const res = await get('?limit=1');
    expect(res.status).toBe(200);
    const items = await json<{ due_date: string }[]>(res);
    expect(items.map((i) => i.due_date)).toEqual(['2026-07-01']);
  });

  it('limit=100 returns everything, same as no limit', async () => {
    const all = await json<unknown[]>(await get());
    const capped = await json<unknown[]>(await get('?limit=100'));
    expect(all).toHaveLength(3);
    expect(capped).toEqual(all);
  });

  it.each(['0', '101'])('limit=%s is 400 naming the bounds', async (n) => {
    const res = await get(`?limit=${n}`);
    expect(res.status).toBe(400);
    const body = await json<{ error: string; issues: { message: string }[] }>(res);
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('between 1 and 100');
  });

  it('limit=abc is 400 and an unknown id with a valid limit is 404', async () => {
    expect((await get('?limit=abc')).status).toBe(400);
    expect((await get('?limit=1', 9999)).status).toBe(404);
  });
});
