import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let db: ReturnType<typeof openDb>;
let svc: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const create = async (title = 'x') =>
  (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title, severity: 'SEV3' }))).id;
const titleOf = async (id: number) => (await json<{ title: string }>(await send('GET', `/incidents/${id}`))).title;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
});

describe('PATCH /incidents/:id title cap', () => {
  it('accepts a 200-character title', async () => {
    const id = await create();
    const t = 'a'.repeat(200);
    expect((await send('PATCH', `/incidents/${id}`, { title: t })).status).toBe(200);
    expect(await titleOf(id)).toBe(t);
  });

  it('rejects a 201-character title and leaves the title unchanged', async () => {
    const id = await create('keep');
    expect((await send('PATCH', `/incidents/${id}`, { title: 'a'.repeat(201) })).status).toBe(400);
    expect(await titleOf(id)).toBe('keep');
  });

  it('trims before counting', async () => {
    const id = await create();
    expect((await send('PATCH', `/incidents/${id}`, { title: 'a'.repeat(200) + '   ' })).status).toBe(200);
  });

  it('still patches other fields on an incident with a long title', async () => {
    const id = await create();
    db.prepare('UPDATE incidents SET title = ? WHERE id = ?').run('b'.repeat(300), id);
    expect((await send('PATCH', `/incidents/${id}`, { severity: 'SEV2' })).status).toBe(200);
  });

  it('returns the same 400 body shape as other validation failures', async () => {
    const id = await create();
    const long = await json<Record<string, unknown>>(await send('PATCH', `/incidents/${id}`, { title: 'a'.repeat(201) }));
    const empty = await json<Record<string, unknown>>(await send('PATCH', `/incidents/${id}`, { title: '' }));
    expect(Object.keys(long).sort()).toEqual(Object.keys(empty).sort());
  });
});
