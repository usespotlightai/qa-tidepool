import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';

let app: Hono;
let db: Db;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const open = async (title = 'x'): Promise<number> => {
  const res = await send('POST', '/incidents', { service_id: serviceId, title, severity: 'SEV4', responder: 'sam' });
  return ((await res.json()) as IncidentRow).id;
};
const put = (id: number, tags: string[]) => send('PUT', `/incidents/${id}/tags`, { tags });
const list = async () => (await app.request('/tags')).json();

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-01-01T00:00:00Z') });
  const s = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await s.json()) as { id: number }).id;
});

describe('GET /tags', () => {
  it('sends X-Total-Count as the number of distinct tags returned', async () => {
    const empty = await app.request('/tags');
    expect(empty.headers.get('X-Total-Count')).toBe('0');
    const a = await open();
    const b = await open();
    await put(a, ['web', 'db']);
    await put(b, ['db']);
    const res = await app.request('/tags');
    expect(res.headers.get('X-Total-Count')).toBe('2');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect((await app.request('/tags?q=w')).headers.get('X-Total-Count')).toBe('1');
    expect((await app.request('/tags?q=%20')).headers.get('X-Total-Count')).toBe('2');
  });

  it('sends no X-Total-Count on a 400', async () => {
    const res = await app.request('/tags?q=a&q=b');
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Total-Count')).toBeNull();
  });

  it('is empty without tags', async () => {
    const res = await app.request('/tags');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('counts incidents per tag, sorted by tag', async () => {
    const a = await open();
    const b = await open();
    await put(a, ['web', 'db']);
    await put(b, ['db', 'vendor:stripe']);
    expect(await list()).toEqual([
      { tag: 'db', count: 2 },
      { tag: 'vendor:stripe', count: 1 },
      { tag: 'web', count: 1 },
    ]);
  });

  it('follows replaced and cleared tags', async () => {
    const a = await open();
    await put(a, ['db', 'web']);
    await put(a, ['web']);
    expect(await list()).toEqual([{ tag: 'web', count: 1 }]);
    await put(a, []);
    expect(await list()).toEqual([]);
  });

  it('counts resolved incidents', async () => {
    const a = await open();
    await put(a, ['db']);
    expect((await send('POST', `/incidents/${a}/resolve`)).status).toBe(200);
    expect(await list()).toEqual([{ tag: 'db', count: 1 }]);
  });

  it('drops the tags of a deleted incident', async () => {
    const a = await open();
    const b = await open();
    await put(a, ['db']);
    await put(b, ['db', 'web']);
    db.prepare('DELETE FROM incident_timeline WHERE incident_id = ?').run(b);
    db.prepare('DELETE FROM incident_escalations WHERE incident_id = ?').run(b);
    db.prepare('DELETE FROM incidents WHERE id = ?').run(b);
    expect(await list()).toEqual([{ tag: 'db', count: 1 }]);
  });

  it('sets the list headers and echoes the request id', async () => {
    const res = await app.request('/tags', { headers: { 'x-request-id': 'req-1' } });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('vary')).toContain('Accept-Encoding');
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
  });

  describe('?q= prefix filter', () => {
    const seed = async () => {
      const a = await open();
      const b = await open();
      await put(a, ['pay', 'paging', 'a_b']);
      await put(b, ['pay', 'axb']);
    };
    const q = async (qs: string) => (await app.request(`/tags${qs}`)).json();

    it('keeps tags starting with q, with counts and order unchanged', async () => {
      await seed();
      expect(await q('?q=pa')).toEqual([
        { tag: 'paging', count: 1 },
        { tag: 'pay', count: 2 },
      ]);
    });

    it('trims and ignores case', async () => {
      await seed();
      const expected = await q('?q=pa');
      expect(await q('?q=PA')).toEqual(expected);
      expect(await q('?q=%20pa%20')).toEqual(expected);
    });

    it('ignores a blank q', async () => {
      await seed();
      const all = await list();
      expect(await q('?q=')).toEqual(all);
      expect(await q('?q=%20%20')).toEqual(all);
    });

    it('matches a prefix, not a substring', async () => {
      await seed();
      expect(await q('?q=ay')).toEqual([]);
    });

    it('treats _ and % as literal text', async () => {
      await seed();
      expect(await q('?q=a_b')).toEqual([{ tag: 'a_b', count: 1 }]);
      expect(await q('?q=%25')).toEqual([]);
    });

    it('400s naming q when repeated', async () => {
      const res = await app.request('/tags?q=a&q=b');
      expect(res.status).toBe(400);
      const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
      expect(body.issues[0]?.path).toEqual(['q']);
      expect(body.issues[0]?.message).toBe('q must not be repeated');
    });

    it('keeps the headers', async () => {
      const res = await app.request('/tags?q=pa');
      expect(res.headers.get('cache-control')).toBe('no-store');
    });
  });

  describe('?sort', () => {
    const seed = async () => {
      const a = await open();
      const b = await open();
      const c = await open();
      await put(a, ['alpha', 'zeta', 'mid']);
      await put(b, ['zeta', 'mid']);
      await put(c, ['zeta']);
    };

    it('sorts by name by default and with sort=name', async () => {
      await seed();
      const names = ['alpha', 'mid', 'zeta'];
      expect(((await list()) as { tag: string }[]).map((t) => t.tag)).toEqual(names);
      const res = await app.request('/tags?sort=name');
      expect(((await res.json()) as { tag: string }[]).map((t) => t.tag)).toEqual(names);
    });

    it('sorts by count, most used first, ties by name', async () => {
      await seed();
      const res = await app.request('/tags?sort=count');
      expect(await res.json()).toEqual([
        { tag: 'zeta', count: 3 },
        { tag: 'mid', count: 2 },
        { tag: 'alpha', count: 1 },
      ]);
    });

    it('breaks count ties by name', async () => {
      const a = await open();
      await put(a, ['b', 'a', 'c']);
      const res = await app.request('/tags?sort=count');
      expect(((await res.json()) as { tag: string }[]).map((t) => t.tag)).toEqual(['a', 'b', 'c']);
    });

    it('filters by q first, then sorts', async () => {
      const a = await open();
      const b = await open();
      await put(a, ['x-a', 'x-b', 'other']);
      await put(b, ['x-b', 'other']);
      const res = await app.request('/tags?q=x&sort=count');
      expect(await res.json()).toEqual([
        { tag: 'x-b', count: 2 },
        { tag: 'x-a', count: 1 },
      ]);
    });

    it.each(['sort=', 'sort=bogus', 'sort=COUNT', 'sort=name&sort=count'])('rejects %s with 400 and no X-Total-Count', async (qs) => {
      const res = await app.request(`/tags?${qs}`, { headers: { 'if-none-match': '*' } });
      expect(res.status).toBe(400);
      expect(res.headers.get('X-Total-Count')).toBeNull();
    });

    it('has a different ETag per order and answers 304 on a match', async () => {
      await seed();
      const byName = await app.request('/tags?sort=name');
      const byCount = await app.request('/tags?sort=count');
      const etag = byCount.headers.get('ETag')!;
      expect(etag).not.toBe(byName.headers.get('ETag'));
      const res = await app.request('/tags?sort=count', { headers: { 'if-none-match': etag } });
      expect(res.status).toBe(304);
    });
  });
});
