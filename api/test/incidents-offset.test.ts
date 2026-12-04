import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let serviceId: number;
const ids: number[] = [];

const get = (query: string) => app.request(`/incidents${query}`);
const idsOf = async (query: string) => ((await (await get(query)).json()) as { id: number }[]).map((i) => i.id);

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const res = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'payments' }),
  });
  serviceId = ((await res.json()) as { id: number }).id;
  ids.length = 0;
  for (let n = 0; n < 3; n++) {
    const r = db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at)
         VALUES (?, 't', 'SEV2', 1, 'triggered', ?)`,
      )
      .run(serviceId, new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString());
    ids.push(Number(r.lastInsertRowid));
  }
});

describe('GET /incidents ?offset=', () => {
  it('offset=0 equals no offset', async () => {
    expect(await idsOf('?offset=0')).toEqual(await idsOf(''));
    expect(await idsOf('')).toEqual([ids[2], ids[1], ids[0]]);
  });

  it('offset=1 skips the newest, and the oldest with order=asc', async () => {
    expect(await idsOf('?offset=1')).toEqual([ids[1], ids[0]]);
    expect(await idsOf('?offset=1&order=asc')).toEqual([ids[1], ids[2]]);
  });

  it('offset=10000 gives an empty list', async () => {
    const res = await get('?offset=10000');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it.each(['10001', '-1', 'abc', '1.5', ''])('rejects offset=%s with a 400 naming the bounds', async (v) => {
    const res = await get(`?offset=${v}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    const issue = body.issues.find((i) => i.path[0] === 'offset');
    expect(issue?.message).toContain('0');
    expect(issue?.message).toContain('10000');
  });

  it('rejects a repeated offset naming offset', async () => {
    const res = await get('?offset=1&offset=2');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[] }[] };
    expect(body.issues.some((i) => i.path[0] === 'offset')).toBe(true);
  });

  it('applies the offset before the limit', async () => {
    expect(await idsOf('?offset=1&limit=1')).toEqual([ids[1]]);
  });

  it('works with paged=true', async () => {
    const res = await get('?paged=true&limit=1&offset=1');
    const body = (await res.json()) as { items: { id: number }[]; next_cursor: string | null };
    expect(body.items.map((i) => i.id)).toEqual([ids[1]]);
    expect(body.next_cursor).not.toBeNull();
    const last = await get('?paged=true&limit=1&offset=2');
    expect(((await last.json()) as { next_cursor: string | null }).next_cursor).toBeNull();
  });

  it('still answers 304 on a matching ETag', async () => {
    const first = await get('?offset=1');
    const etag = first.headers.get('etag') ?? '';
    const res = await app.request('/incidents?offset=1', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
  });
});
