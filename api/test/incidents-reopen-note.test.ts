import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let id: number;

const post = (path: string, body?: string, headers: Record<string, string> = {}) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
const json = (v: unknown) => JSON.stringify(v);
const reopen = (body?: string, headers?: Record<string, string>) => post(`/incidents/${id}/reopen`, body, headers);
const timeline = async () =>
  (await (await app.request(`/incidents/${id}/timeline`)).json()) as { kind: string; body: string; author: string | null }[];
const status = async () => ((await (await app.request(`/incidents/${id}`)).json()) as { status: string }).status;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const svc = await post('/services', json({ name: 'checkout', owner_team: 'payments' }));
  const service_id = ((await svc.json()) as { id: number }).id;
  const inc = await post('/incidents', json({ service_id, title: 'db down', severity: 'SEV4' }));
  id = ((await inc.json()) as { id: number }).id;
  await post(`/incidents/${id}/resolve`);
});

describe('POST /incidents/:id/reopen with a note', () => {
  it('adds the trimmed note after the status_change, authored by the actor', async () => {
    const res = await reopen(json({ note: '  came back  ' }), { 'X-Tidepool-User': 'ana' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('triggered');
    const t = await timeline();
    expect(t.map((e) => e.kind)).toEqual(['status_change', 'status_change', 'note']);
    expect(t[2]).toMatchObject({ body: 'came back', author: 'ana' });
  });

  it('accepts a 1000-char note', async () => {
    expect((await reopen(json({ note: 'x'.repeat(1000) }))).status).toBe(200);
  });

  it.each([undefined, '', '{}', json({})])('works without a note (%j)', async (body) => {
    expect((await reopen(body)).status).toBe(200);
    expect((await timeline()).some((e) => e.kind === 'note')).toBe(false);
  });

  it.each([
    ['empty', json({ note: '' })],
    ['whitespace', json({ note: '   ' })],
    ['too long', json({ note: 'x'.repeat(1001) })],
    ['number', json({ note: 123 })],
    ['null', json({ note: null })],
    ['unknown key', json({ note: 'a', extra: 1 })],
    ['malformed', '{nope'],
  ])('400 for %s and changes nothing', async (_n, body) => {
    const before = await timeline();
    expect((await reopen(body)).status).toBe(400);
    expect(await status()).toBe('resolved');
    expect(await timeline()).toEqual(before);
  });

  it('409 on a non-resolved incident adds no note', async () => {
    await reopen(json({ note: 'first' }));
    expect((await reopen(json({ note: 'second' }))).status).toBe(409);
    expect((await timeline()).filter((e) => e.kind === 'note')).toHaveLength(1);
  });
});
