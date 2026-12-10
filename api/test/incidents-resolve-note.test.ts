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
const resolve = (body?: string, headers?: Record<string, string>) => post(`/incidents/${id}/resolve`, body, headers);
const timeline = async () =>
  (await (await app.request(`/incidents/${id}/timeline`)).json()) as { kind: string; body: string; author: string | null }[];
const status = async () => ((await (await app.request(`/incidents/${id}`)).json()) as { status: string }).status;
const create = async (severity: string) => {
  const svc = await post('/services', json({ name: `svc-${severity}`, owner_team: 'payments' }));
  const service_id = ((await svc.json()) as { id: number }).id;
  const inc = await post('/incidents', json({ service_id, title: 'db down', severity }));
  return ((await inc.json()) as { id: number }).id;
};

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  id = await create('SEV4');
});

describe('POST /incidents/:id/resolve with a note', () => {
  it('adds the trimmed note after the status_change, authored by the actor', async () => {
    const res = await resolve(json({ note: '  fixed by rollback  ' }), { 'X-Tidepool-User': 'ana' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('resolved');
    const t = await timeline();
    expect(t.map((e) => e.kind)).toEqual(['status_change', 'note']);
    expect(t[1]).toMatchObject({ body: 'fixed by rollback', author: 'ana' });
  });

  it('accepts a 1000-char note', async () => {
    expect((await resolve(json({ note: 'x'.repeat(1000) }))).status).toBe(200);
  });

  it.each([undefined, '', '{}', json({})])('works without a note (%j)', async (body) => {
    expect((await resolve(body)).status).toBe(200);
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
    expect((await resolve(body)).status).toBe(400);
    expect(await status()).toBe('triggered');
    expect(await timeline()).toEqual(before);
  });

  it('409 when a non-SEV4 incident is not acknowledged adds no note', async () => {
    const sev1 = await create('SEV1');
    const res = await post(`/incidents/${sev1}/resolve`, json({ note: 'nope' }));
    expect(res.status).toBe(409);
    const t = (await (await app.request(`/incidents/${sev1}/timeline`)).json()) as { kind: string }[];
    expect(t.some((e) => e.kind === 'note')).toBe(false);
  });

  it('409 on a second resolve adds no note and records the event once', async () => {
    await resolve(json({ note: 'first' }));
    expect((await resolve(json({ note: 'second' }))).status).toBe(409);
    expect((await timeline()).filter((e) => e.kind === 'note')).toHaveLength(1);
    const n = db.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE type = 'incident.resolved'").get() as { n: number };
    expect(n.n).toBe(1);
  });
});
