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
const ack = (body?: string, headers?: Record<string, string>) => post(`/incidents/${id}/acknowledge`, body, headers);
const timeline = async () =>
  (await (await app.request(`/incidents/${id}/timeline`)).json()) as { kind: string; body: string; author: string | null }[];
const status = async () => ((await (await app.request(`/incidents/${id}`)).json()) as { status: string }).status;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const svc = await post('/services', json({ name: 'checkout', owner_team: 'payments' }));
  const service_id = ((await svc.json()) as { id: number }).id;
  const inc = await post('/incidents', json({ service_id, title: 'db down', severity: 'SEV2' }));
  id = ((await inc.json()) as { id: number }).id;
});

describe('POST /incidents/:id/acknowledge with a note', () => {
  it('adds the trimmed note after the status_change, authored by the actor', async () => {
    const res = await ack(json({ note: '  looking now  ' }), { 'X-Tidepool-User': 'ana' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('acknowledged');
    const t = await timeline();
    expect(t.map((e) => e.kind)).toEqual(['status_change', 'note']);
    expect(t[1]).toMatchObject({ body: 'looking now', author: 'ana' });
  });

  it('accepts a 1000-char note', async () => {
    expect((await ack(json({ note: 'x'.repeat(1000) }))).status).toBe(200);
  });

  it.each([undefined, '', '{}', json({})])('works without a note (%j)', async (body) => {
    expect((await ack(body)).status).toBe(200);
    expect((await timeline()).map((e) => e.kind)).toEqual(['status_change']);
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
    expect((await ack(body)).status).toBe(400);
    expect(await status()).toBe('triggered');
    expect(await timeline()).toEqual([]);
  });

  it('409 on a second ack adds no note', async () => {
    await ack(json({ note: 'first' }));
    expect((await ack(json({ note: 'second' }))).status).toBe(409);
    expect((await timeline()).filter((e) => e.kind === 'note')).toHaveLength(1);
  });

  it('404 on an unknown incident', async () => {
    expect((await post('/incidents/999/acknowledge', json({ note: 'a' }))).status).toBe(404);
  });

  it('resolve takes the same note and adds it to the timeline', async () => {
    await ack();
    expect((await post(`/incidents/${id}/resolve`, json({ note: 'bye' }))).status).toBe(200);
    expect((await timeline()).filter((e) => e.kind === 'note').map((e) => e.body)).toContain('bye');
  });
});
