import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

function seed(n: number, team = 'team'): void {
  for (let i = 1; i <= n; i++) db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(`svc-${team}-${i}`, team);
}
const names = async (res: Response) => ((await res.json()) as { name: string }[]).map((s) => s.name);

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
});

describe('GET /services paging', () => {
  it('without params returns everything with the total', async () => {
    seed(5);
    const res = await app.request('/services');
    expect(res.status).toBe(200);
    expect((await names(res)).length).toBe(5);
    expect(res.headers.get('x-total-count')).toBe('5');
  });

  it('limit, offset and both, offset before limit', async () => {
    seed(5);
    const a = await app.request('/services?limit=2');
    expect(await names(a)).toEqual(['svc-team-1', 'svc-team-2']);
    expect(a.headers.get('x-total-count')).toBe('5');
    const b = await app.request('/services?offset=3');
    expect(await names(b)).toEqual(['svc-team-4', 'svc-team-5']);
    const c = await app.request('/services?offset=1&limit=2');
    expect(await names(c)).toEqual(['svc-team-2', 'svc-team-3']);
    expect(c.headers.get('x-total-count')).toBe('5');
  });

  it('counts after filters and past-the-end offset gives [] with the full count', async () => {
    seed(3, 'a');
    seed(2, 'b');
    const res = await app.request('/services?team=a&limit=1');
    expect(res.headers.get('x-total-count')).toBe('3');
    const q = await app.request('/services?q=svc-b&limit=1');
    expect(q.headers.get('x-total-count')).toBe('2');
    const past = await app.request('/services?team=a&offset=50');
    expect(await past.json()).toEqual([]);
    expect(past.headers.get('x-total-count')).toBe('3');
  });

  it.each(['limit=0', 'limit=101', 'limit=abc', 'limit=', 'limit=1.5', 'offset=-1', 'offset=10001', 'offset=x', 'limit=1&limit=2', 'offset=1&offset=2'])(
    '400 on %s without X-Total-Count',
    async (qs) => {
      const res = await app.request(`/services?${qs}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('x-total-count')).toBeNull();
    },
  );

  it('a repeated q still works and unknown keys are ignored', async () => {
    seed(2);
    expect((await app.request('/services?q=svc&q=zzz')).status).toBe(200);
    expect((await app.request('/services?foo=1')).status).toBe(200);
  });

  it('a 304 carries X-Total-Count', async () => {
    seed(3);
    const first = await app.request('/services?limit=1');
    const res = await app.request('/services?limit=1', { headers: { 'If-None-Match': first.headers.get('etag')! } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
  });
});
