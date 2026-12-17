import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = () => new Date('2026-06-15T12:00:00Z');
let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const create = async (title: string, due_date = '2026-07-01') =>
  json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, { title, owner_email: 'ann@example.io', due_date }));

beforeAll(async () => {
  app = createApp(openDb(':memory:'), { now });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
});

describe('GET /action-items/:id', () => {
  it('returns the item as created', async () => {
    const created = await create('one');
    const res = await send('GET', `/action-items/${created.id}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...created, overdue: false });
  });

  const overdueOf = async (id: number) => (await json<{ overdue: boolean }>(await send('GET', `/action-items/${id}`))).overdue;

  it('is overdue when open and due before today', async () => {
    expect(await overdueOf((await create('past', '2026-06-14')).id)).toBe(true);
  });

  it('is not overdue when due today or later', async () => {
    expect(await overdueOf((await create('today', '2026-06-15')).id)).toBe(false);
    expect(await overdueOf((await create('later')).id)).toBe(false);
  });

  it('is not overdue once done', async () => {
    const { id } = await create('past done', '2026-06-14');
    await send('PATCH', `/action-items/${id}`, { status: 'done' });
    expect(await overdueOf(id)).toBe(false);
  });

  it('matches the overdue of the same item in the list', async () => {
    const { id } = await create('list match', '2026-06-01');
    const list = await json<{ id: number; overdue: boolean }[]>(await send('GET', '/action-items'));
    expect(list.find((i) => i.id === id)?.overdue).toBe(await overdueOf(id));
  });

  it('reflects a PATCH to done', async () => {
    const { id } = await create('two');
    await send('PATCH', `/action-items/${id}`, { status: 'done' });
    const body = await json<{ status: string; completed_at: string | null }>(await send('GET', `/action-items/${id}`));
    expect(body.status).toBe('done');
    expect(body.completed_at).toBeTruthy();
  });

  it('404s naming an unknown id', async () => {
    const res = await send('GET', '/action-items/999');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'action item 999 not found' });
  });

  it('404s naming a non-numeric id', async () => {
    const res = await send('GET', '/action-items/abc');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'action item abc not found' });
  });

  it('does not shadow /action-items/summary', async () => {
    const res = await send('GET', '/action-items/summary');
    expect(res.status).toBe(200);
    expect(await res.json()).toBeInstanceOf(Array);
  });

  it('404s after DELETE', async () => {
    const { id } = await create('three');
    await send('DELETE', `/action-items/${id}`);
    expect((await send('GET', `/action-items/${id}`)).status).toBe(404);
  });
});
