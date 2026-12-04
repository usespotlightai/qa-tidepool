import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addTimelineEntry, type TimelineRow } from '../src/timeline.js';

let app: Hono;
let db: Db;
let incidentId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const url = () => `/incidents/${incidentId}/timeline`;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const serviceId = ((await s.json()) as { id: number }).id;
  const i = await send('POST', '/incidents', { service_id: serviceId, title: 'x', severity: 'SEV2' });
  incidentId = ((await i.json()) as { id: number }).id;
});

describe('timeline content type', () => {
  const post = (path: string, headers: Record<string, string>, body: string) =>
    app.request(path, { method: 'POST', headers, body });
  const count = async () => ((await (await send('GET', url())).json()) as unknown[]).length;

  it('answers 415 for text/plain and inserts nothing', async () => {
    const res = await post(url(), { 'content-type': 'text/plain' }, '{"body":"x"}');
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({
      error: 'unsupported media type',
      detail: 'Content-Type must be application/json',
    });
    expect(await count()).toBe(0);
  });

  it('answers 415 without a Content-Type', async () => {
    expect((await post(url(), {}, '{"body":"x"}')).status).toBe(415);
  });

  it('accepts application/json, with parameters too', async () => {
    expect((await post(url(), { 'content-type': 'application/json' }, '{"body":"x"}')).status).toBe(201);
    expect((await post(url(), { 'content-type': 'Application/JSON; charset=utf-8' }, '{"body":"y"}')).status).toBe(201);
  });

  it('checks the incident first, then the body', async () => {
    expect((await post('/incidents/9999/timeline', { 'content-type': 'text/plain' }, '{"body":"x"}')).status).toBe(404);
    expect((await post(url(), { 'content-type': 'application/json' }, '{bad')).status).toBe(400);
  });
});

describe('timeline', () => {
  it('adds notes and lists them oldest first', async () => {
    const res = await send('POST', url(), { body: 'first', author: 'ana' });
    expect(res.status).toBe(201);
    const row = (await res.json()) as TimelineRow;
    expect(row).toMatchObject({ incident_id: incidentId, kind: 'note', body: 'first', author: 'ana' });
    await send('POST', url(), { body: 'second' });
    await send('POST', url(), { body: 'third' });
    const list = (await (await send('GET', url())).json()) as TimelineRow[];
    expect(list.map((e) => e.body)).toEqual(['first', 'second', 'third']);
    expect(list[1]?.author).toBeNull();
  });

  it('keeps insertion order with identical created_at', async () => {
    for (let n = 0; n < 20; n++) addTimelineEntry(db, incidentId, 'note', `n${n}`);
    db.prepare('UPDATE incident_timeline SET created_at = ?').run('2026-01-01T00:00:00.000Z');
    const list = (await (await send('GET', url())).json()) as TimelineRow[];
    expect(list.map((e) => e.body)).toEqual(Array.from({ length: 20 }, (_, n) => `n${n}`));
  });

  it('only lists entries of the requested incident', async () => {
    const other = db
      .prepare("INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'y', 'SEV3', 'now')")
      .run();
    addTimelineEntry(db, Number(other.lastInsertRowid), 'note', 'theirs');
    await send('POST', url(), { body: 'mine' });
    const list = (await (await send('GET', url())).json()) as TimelineRow[];
    expect(list.map((e) => e.body)).toEqual(['mine']);
  });

  it.each([
    ['missing body', {}],
    ['empty body', { body: '' }],
    ['whitespace body', { body: '   ' }],
    ['non-string body', { body: 5 }],
    ['empty author', { body: 'x', author: ' ' }],
    ['unknown key kind', { body: 'x', kind: 'status_change' }],
  ])('rejects %s with 400', async (_name, payload) => {
    expect((await send('POST', url(), payload)).status).toBe(400);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await app.request(url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{nope',
    });
    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown or non-numeric incident, before body validation', async () => {
    for (const id of ['9999', 'abc']) {
      expect((await send('GET', `/incidents/${id}/timeline`)).status).toBe(404);
      expect((await send('POST', `/incidents/${id}/timeline`, { body: 'x' })).status).toBe(404);
      expect((await send('POST', `/incidents/${id}/timeline`, {})).status).toBe(404);
    }
  });

  it('has no mutation routes', async () => {
    const paths = [url(), `${url()}/1`];
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      for (const p of paths) expect((await send(method, p, { body: 'x' })).status).toBe(404);
    }
  });

  it('addTimelineEntry writes status_change entries that show up in the list', async () => {
    addTimelineEntry(db, incidentId, 'status_change', 'triggered -> acknowledged', 'bob');
    const list = (await (await send('GET', url())).json()) as TimelineRow[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'status_change', author: 'bob' });
  });

  it('addTimelineEntry throws for an unknown incident', () => {
    expect(() => addTimelineEntry(db, 9999, 'note', 'x')).toThrow();
  });
});
