import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

type Row = { service_name: string };

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
  const ins = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  ins.run('a-1', 'alpha');
  ins.run('b-1', 'beta');
  ins.run('a-2', 'alpha');
  ins.run('a-3', 'alpha');
  ins.run('c-1', 'Alpha');
});

const names = async (res: Response) => ((await res.json()) as Row[]).map((r) => r.service_name);

describe('GET /slo?team=', () => {
  it('returns only that team, with a filtered X-Total-Count', async () => {
    const res = await app.request('/slo?team=alpha');
    expect(res.status).toBe(200);
    expect(await names(res)).toEqual(['a-1', 'a-2', 'a-3']);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('paginates within the filter and counts before limit/offset', async () => {
    const res = await app.request('/slo?team=alpha&order=desc&limit=1&offset=1');
    expect(await names(res)).toEqual(['a-2']);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is case-sensitive', async () => {
    const res = await app.request('/slo?team=Alpha');
    expect(await names(res)).toEqual(['c-1']);
    expect(res.headers.get('x-total-count')).toBe('1');
  });

  it('gives [] and 0 for an unknown team', async () => {
    const res = await app.request('/slo?team=nope');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('rejects an empty or repeated team with 400', async () => {
    expect((await app.request('/slo?team=')).status).toBe(400);
    expect((await app.request('/slo?team=a&team=b')).status).toBe(400);
  });

  it('leaves the unfiltered list alone', async () => {
    const res = await app.request('/slo');
    expect(res.headers.get('x-total-count')).toBe('5');
  });

  it('keeps ETags per filter and answers 304 with the filtered count', async () => {
    const a = await app.request('/slo?team=alpha');
    const b = await app.request('/slo?team=beta');
    const etag = a.headers.get('etag') as string;
    expect(etag).not.toBe(b.headers.get('etag'));
    const res = await app.request('/slo?team=alpha', { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
    expect((await app.request('/slo?team=beta', { headers: { 'If-None-Match': etag } })).status).toBe(200);
  });
});
