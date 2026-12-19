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
const add = async () =>
  (await json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' }))).id;
const open = async () => (await json<{ open_action_items: number }>(await send('GET', `/postmortems/${pm}`))).open_action_items;

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
});

describe('GET /postmortems/:id open_action_items', () => {
  it('is 0 without action items', async () => {
    expect(await open()).toBe(0);
  });

  it('counts only open items', async () => {
    await add();
    const done = await add();
    await add();
    await send('PATCH', `/action-items/${done}`, { status: 'done' });
    const body = await json<{ open_action_items: number; action_items: unknown[] }>(await send('GET', `/postmortems/${pm}`));
    expect(body.open_action_items).toBe(2);
    expect(body.action_items).toHaveLength(3);
  });

  it('changes the ETag when the count changes', async () => {
    const id = await add();
    const before = (await send('GET', `/postmortems/${pm}`)).headers.get('etag');
    await send('PATCH', `/action-items/${id}`, { status: 'done' });
    expect((await send('GET', `/postmortems/${pm}`)).headers.get('etag')).not.toBe(before);
  });
});
