import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addTimelineEntry } from '../src/timeline.js';

let app: Hono;
let id: number;
let db: Db;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2030-05-06T07:08:09.000Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  id = ((await (await send('POST', '/incidents', { service_id: 1, title: 'db down', severity: 'SEV1' })).json()) as { id: number }).id;
});

describe('GET /incidents/:id/timeline query parameters', () => {
  it('returns the entries with no query', async () => {
    const res = await send('GET', `/incidents/${id}/timeline`);
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  it('rejects an unknown parameter, naming it', async () => {
    const res = await send('GET', `/incidents/${id}/timeline?foo=bar`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('foo');
  });

  it('names every unknown parameter, and rejects empty and repeated keys', async () => {
    const both = await send('GET', `/incidents/${id}/timeline?foo=1&bar=2`);
    expect(both.status).toBe(400);
    const text = JSON.stringify(((await both.json()) as { issues: unknown[] }).issues);
    expect(text).toContain('foo');
    expect(text).toContain('bar');
    expect((await send('GET', `/incidents/${id}/timeline?foo=1&foo=2`)).status).toBe(400);
    expect((await send('GET', `/incidents/${id}/timeline?x=`)).status).toBe(400);
  });

  describe('offset', () => {
    type Entry = { id: number };
    const get = async (q: string) => send('GET', `/incidents/${id}/timeline${q}`);
    const issuesOf = async (res: Response) => JSON.stringify(((await res.json()) as { issues: unknown[] }).issues);
    let all: Entry[];
    beforeEach(async () => {
      for (const body of ['a', 'b', 'c']) await send('POST', `/incidents/${id}/timeline`, { body });
      all = (await (await get('')).json()) as Entry[];
      expect(all.length).toBeGreaterThanOrEqual(3);
    });

    it('offset=0 matches no query', async () => {
      const res = await get('?offset=0');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(all);
    });

    it('offset=1 skips the first entry', async () => {
      expect(await (await get('?offset=1')).json()).toEqual(all.slice(1));
    });

    it('offset=10000 returns [] with the full total', async () => {
      const res = await get('?offset=10000');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
      expect(res.headers.get('X-Total-Count')).toBe(String(all.length));
    });

    it.each(['10001', '-1', 'abc', '', '1.5', ' 5', '1e1', '1&offset=2'])('offset=%s is a 400 naming the bounds', async (v) => {
      const res = await get(`?offset=${v}`);
      expect(res.status).toBe(400);
      expect(await issuesOf(res)).toContain('between 0 and 10000');
    });

    it('combines with limit', async () => {
      expect(await (await get('?offset=1&limit=1')).json()).toEqual(all.slice(1, 2));
    });

    it('combines with order=desc', async () => {
      const desc = (await (await get('?order=desc')).json()) as Entry[];
      expect(await (await get('?order=desc&offset=1')).json()).toEqual(desc.slice(1));
    });

    it('applies after since', async () => {
      const at = encodeURIComponent('1970-01-01T00:00:00.000+00:00');
      expect(await (await get(`?since=${at}&offset=1`)).json()).toEqual(all.slice(1));
    });

    it('404 wins over a bad offset', async () => {
      expect((await send('GET', '/incidents/999/timeline?offset=10001')).status).toBe(404);
    });

    it('ETag differs by offset', async () => {
      const a = (await get('')).headers.get('ETag')!;
      const b = (await get('?offset=1')).headers.get('ETag')!;
      expect(a).not.toBe(b);
      const cond = (inm: string) =>
        app.request(`/incidents/${id}/timeline?offset=1`, { headers: { 'if-none-match': inm } });
      expect((await cond(b)).status).toBe(304);
      expect((await cond(a)).status).toBe(200);
    });
  });

  describe('limit', () => {
    type Entry = { id: number };
    const get = async (q: string) => send('GET', `/incidents/${id}/timeline${q}`);
    const issuesOf = async (res: Response) => JSON.stringify(((await res.json()) as { issues: unknown[] }).issues);
    let all: Entry[];
    beforeEach(async () => {
      for (const body of ['a', 'b', 'c']) await send('POST', `/incidents/${id}/timeline`, { body });
      all = (await (await get('')).json()) as Entry[];
      expect(all.length).toBeGreaterThanOrEqual(3);
    });

    it('limit=1 returns the first entry', async () => {
      const res = await get('?limit=1');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(all.slice(0, 1));
    });

    it('limit=2 caps the list to the oldest two', async () => {
      expect(await (await get('?limit=2')).json()).toEqual(all.slice(0, 2));
    });

    it('limit=100 returns everything when fewer exist', async () => {
      const res = await get('?limit=100');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(all);
    });

    it('limit=100 returns exactly 100 of 101 entries', async () => {
      for (let i = 0; i < 101; i++) await send('POST', `/incidents/${id}/timeline`, { body: `n${i}` });
      expect(((await (await get('?limit=100')).json()) as Entry[]).length).toBe(100);
    });

    it.each(['0', '101'])('limit=%s is a 400 naming the bounds', async (v) => {
      const res = await get(`?limit=${v}`);
      expect(res.status).toBe(400);
      const text = await issuesOf(res);
      expect(text).toContain('1 and 100');
    });

    it.each(['abc', '', '1.5', '-1', ' 5', '1e1', '0x10', '1&limit=2'])('limit=%s is a 400', async (v) => {
      const res = await get(`?limit=${v}`);
      expect(res.status).toBe(400);
      expect(await issuesOf(res)).toContain('between 1 and 100');
    });

    it('still names an unknown key beside limit', async () => {
      const res = await get('?limit=1&foo=1');
      expect(res.status).toBe(400);
      expect(await issuesOf(res)).toContain('foo');
    });

    it('answers 404 before checking limit', async () => {
      expect((await send('GET', '/incidents/999/timeline?limit=0')).status).toBe(404);
    });
  });

  describe('since', () => {
    type Entry = { id: number; body: string };
    const get = (q: string) => send('GET', `/incidents/${id}/timeline${q}`);
    const bodies = async (q: string) => ((await (await get(q)).json()) as Entry[]).map((e) => e.body);
    const issuesOf = async (res: Response) => JSON.stringify(((await res.json()) as { issues: unknown[] }).issues);
    beforeEach(() => {
      // Creation is stamped by the real clock, so the incident's own entries are moved far into the past.
      db.prepare('UPDATE incident_timeline SET created_at = ? WHERE incident_id = ?').run('2000-01-01T00:00:00.000Z', id);
      for (const [body, at] of [
        ['early', '2026-06-15T10:00:00.000Z'],
        ['mid', '2026-06-15T11:00:00.000Z'],
        ['late', '2026-06-15T12:00:00.000Z'],
      ] as const) {
        addTimelineEntry(db, id, 'note', body, undefined, new Date(at));
      }
    });

    it('includes an entry exactly at since and excludes one 1 ms earlier', async () => {
      expect(await bodies('?since=2026-06-15T11:00:00.000Z')).toEqual(['mid', 'late']);
      expect(await bodies('?since=2026-06-15T11:00:00.001Z')).toEqual(['late']);
    });

    it('treats an offset as the same instant in UTC', async () => {
      expect(await bodies('?since=2026-06-15T13:00:00%2B02:00')).toEqual(['mid', 'late']);
    });

    it('combines with limit and order', async () => {
      expect(await bodies('?since=2026-06-15T10:00:00Z&limit=2')).toEqual(['early', 'mid']);
      expect(await bodies('?since=2026-06-15T10:00:00Z&limit=2&order=desc')).toEqual(['late', 'mid']);
    });

    it('is applied before limit', async () => {
      expect(await bodies('?since=2026-06-15T12:00:00Z&limit=1')).toEqual(['late']);
    });

    it('returns an empty list when since is after every entry', async () => {
      const res = await get('?since=2027-01-01T00:00:00Z');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    });

    it.each(['garbage', '2026-06-15', '2026-06-15T12:00:00', '', '2026-13-40T00:00:00Z'])(
      'since=%s is a 400 naming since',
      async (v) => {
        const res = await get(`?since=${v}`);
        expect(res.status).toBe(400);
        expect(await issuesOf(res)).toContain('since');
      },
    );

    it('rejects a repeated since', async () => {
      const res = await get('?since=2026-06-15T10:00:00Z&since=2026-06-15T11:00:00Z');
      expect(res.status).toBe(400);
      expect(await issuesOf(res)).toContain('since');
    });

    it('answers 404 before checking since', async () => {
      expect((await send('GET', '/incidents/999/timeline?since=garbage')).status).toBe(404);
    });
  });

  it('answers 404 before checking the query', async () => {
    const res = await send('GET', '/incidents/999/timeline?foo=1');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident 999 not found' });
  });

  it('leaves POST untouched', async () => {
    const res = await send('POST', `/incidents/${id}/timeline?foo=1`, { body: 'hello' });
    expect(res.status).toBe(201);
  });
});
