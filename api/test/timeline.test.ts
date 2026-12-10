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
    ['tabs/newlines body', { body: '\t\n ' }],
    ['non-string body', { body: 5 }],
    ['empty author', { body: 'x', author: ' ' }],
    ['unknown key kind', { body: 'x', kind: 'status_change' }],
  ])('rejects %s with 400', async (_name, payload) => {
    expect((await send('POST', url(), payload)).status).toBe(400);
  });

  describe('body length cap', () => {
    const list = async () => (await (await send('GET', url())).json()) as TimelineRow[];

    it('accepts exactly 2000 characters and stores them in full', async () => {
      const body = 'a'.repeat(2000);
      expect((await send('POST', url(), { body })).status).toBe(201);
      expect((await list()).map((e) => e.body)).toEqual([body]);
    });

    it('rejects 2001 characters with 400 naming body and the limit, storing nothing', async () => {
      const res = await send('POST', url(), { body: 'a'.repeat(2001) });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; issues: { path: string[]; message: string }[] };
      expect(json.error).toBe('invalid request');
      expect(json.issues[0]?.path).toEqual(['body']);
      expect(json.issues[0]?.message).toContain('body');
      expect(json.issues[0]?.message).toContain('2000');
      expect(await list()).toEqual([]);
    });

    it('applies the cap after trimming', async () => {
      expect((await send('POST', url(), { body: `  ${'a'.repeat(2000)}  ` })).status).toBe(201);
    });
  });

  describe('author length cap', () => {
    const list = async () => (await (await send('GET', url())).json()) as TimelineRow[];

    it('accepts exactly 100 characters and stores them in full', async () => {
      const author = 'a'.repeat(100);
      expect((await send('POST', url(), { body: 'x', author })).status).toBe(201);
      expect((await list()).map((e) => e.author)).toEqual([author]);
    });

    it('rejects 101 characters with 400 naming author and the limit, storing nothing', async () => {
      const res = await send('POST', url(), { body: 'x', author: 'a'.repeat(101) });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; issues: { path: string[]; message: string }[] };
      expect(json.error).toBe('invalid request');
      expect(json.issues[0]?.path).toEqual(['author']);
      expect(json.issues[0]?.message).toContain('author');
      expect(json.issues[0]?.message).toContain('100');
      expect(await list()).toEqual([]);
    });

    it('applies the cap after trimming', async () => {
      expect((await send('POST', url(), { body: 'x', author: `  ${'a'.repeat(100)}  ` })).status).toBe(201);
    });
  });

  describe('body trimming', () => {
    const list = async () => (await (await send('GET', url())).json()) as TimelineRow[];

    it('trims surrounding whitespace, keeps inner whitespace, and stores the trimmed value', async () => {
      const res = await send('POST', url(), { body: '  \t hello  world \n ' });
      expect(res.status).toBe(201);
      expect(((await res.json()) as TimelineRow).body).toBe('hello  world');
      expect((await list()).map((e) => e.body)).toEqual(['hello  world']);
    });

    it('rejects a blank body with 400 naming body, storing nothing', async () => {
      const res = await send('POST', url(), { body: '\t\n ' });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; issues: { path: string[] }[] };
      expect(json.error).toBe('invalid request');
      expect(json.issues[0]?.path).toEqual(['body']);
      expect(await list()).toEqual([]);
    });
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

describe('GET timeline order', () => {
  const at = (iso: string) => new Date(iso);
  const list = async (query = '') => {
    const res = await send('GET', `${url()}${query}`);
    return { res, rows: (await res.clone().json()) as TimelineRow[] };
  };
  beforeEach(() => {
    // ids ascend in insertion order; created_at disagrees for the second, ties for the third and fourth.
    addTimelineEntry(db, incidentId, 'note', 'a', undefined, at('2026-01-01T00:00:03Z'));
    addTimelineEntry(db, incidentId, 'note', 'b', undefined, at('2026-01-01T00:00:01Z'));
    addTimelineEntry(db, incidentId, 'note', 'c', undefined, at('2026-01-01T00:00:02Z'));
    addTimelineEntry(db, incidentId, 'note', 'd', undefined, at('2026-01-01T00:00:02Z'));
  });

  it('defaults to id order', async () => {
    const { rows } = await list();
    expect(rows.map((r) => r.body)).toEqual(['a', 'b', 'c', 'd']);
    expect(rows.map((r) => r.id)).toEqual([...rows.map((r) => r.id)].sort((x, y) => x - y));
  });

  it('order=asc sorts on created_at, ties by id ascending', async () => {
    const { res, rows } = await list('?order=asc');
    expect(res.status).toBe(200);
    expect(rows.map((r) => r.body)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('order=desc is the exact reverse, ties by id descending', async () => {
    const { res, rows } = await list('?order=desc');
    expect(res.status).toBe(200);
    expect(rows.map((r) => r.body)).toEqual(['a', 'd', 'c', 'b']);
  });

  it.each(['?order=sideways', '?order=ASC', '?order=', '?order=asc&order=desc', '?order=asc&order=asc'])(
    'answers 400 naming order for %s',
    async (query) => {
      const res = await send('GET', `${url()}${query}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues.some((i) => i.path.includes('order'))).toBe(true);
    },
  );

  it('still rejects any other query key, alongside a valid order', async () => {
    const res = await send('GET', `${url()}?order=asc&foo=1`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { keys?: string[]; path: unknown[] }[] };
    expect(JSON.stringify(body.issues)).toContain('foo');
  });

  it('combines order with limit', async () => {
    const res = await send('GET', `${url()}?order=desc&limit=1`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(1);
  });

  it('answers 404, not 400, for an unknown incident with a bad order', async () => {
    const res = await send('GET', '/incidents/9999/timeline?order=sideways');
    expect(res.status).toBe(404);
  });

  it('leaves the export in id order', async () => {
    const res = await send('GET', `/incidents/${incidentId}/export`);
    const body = (await res.json()) as { timeline: TimelineRow[] };
    expect(body.timeline.map((r) => r.body)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('timeline X-Total-Count', () => {
  const total = async (path: string, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { headers });
    return { res, total: res.headers.get('x-total-count') };
  };

  it('is 0 for an empty timeline', async () => {
    const { res, total: t } = await total(url());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(t).toBe('0');
  });

  it('counts all entries, and stays the total with a limit', async () => {
    for (const b of ['a', 'b', 'c']) addTimelineEntry(db, incidentId, 'note', b);
    expect((await total(url())).total).toBe('3');
    const limited = await total(`${url()}?limit=1`);
    expect(((await limited.res.json()) as unknown[]).length).toBe(1);
    expect(limited.total).toBe('3');
  });

  it('counts only entries at or after since, before the limit', async () => {
    const t0 = new Date('2026-01-01T00:00:00Z');
    for (const [i, b] of ['a', 'b', 'c'].entries()) {
      addTimelineEntry(db, incidentId, 'note', b, undefined, new Date(t0.getTime() + i * 60_000));
    }
    const { res, total: t } = await total(`${url()}?since=2026-01-01T00:01:00Z&limit=1`);
    expect(((await res.json()) as unknown[]).length).toBe(1);
    expect(t).toBe('2');
  });

  it('is on the 304 too', async () => {
    addTimelineEntry(db, incidentId, 'note', 'a');
    const etag = (await app.request(url())).headers.get('etag') as string;
    const { res, total: t } = await total(url(), { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(t).toBe('1');
  });

  it('is absent on 404 and 400', async () => {
    const nf = await total('/incidents/9999/timeline');
    expect(nf.res.status).toBe(404);
    expect(nf.total).toBeNull();
    const bad = await total(`${url()}?limit=0`);
    expect(bad.res.status).toBe(400);
    expect(bad.total).toBeNull();
  });
});
