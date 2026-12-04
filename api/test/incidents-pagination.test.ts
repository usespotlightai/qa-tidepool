import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let serviceId: number;

interface Page {
  items: Array<{ id: number; tags: string[] }>;
  next_cursor: string | null;
}

const get = (query: string) => app.request(`/incidents${query}`);
const page = async (query: string): Promise<Page> => {
  const res = await get(query);
  expect(res.status).toBe(200);
  return (await res.json()) as Page;
};

// Several rows share a created_at so the id tiebreak is exercised.
const insert = (createdAt: string, owner: string | null = null): number =>
  Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at, owner_name, owner_email)
         VALUES (?, 't', 'SEV2', 1, 'triggered', ?, ?, ?)`,
      )
      .run(serviceId, createdAt, owner && 'Owner', owner).lastInsertRowid,
  );

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const res = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'payments' }),
  });
  serviceId = ((await res.json()) as { id: number }).id;
});

const walk = async (query: string): Promise<number[]> => {
  const ids: number[] = [];
  let cursor: string | null = null;
  do {
    const p: Page = await page(`${query}${cursor ? `&cursor=${cursor}` : ''}`);
    ids.push(...p.items.map((i) => i.id));
    cursor = p.next_cursor;
  } while (cursor);
  return ids;
};

describe('GET /incidents paging', () => {
  it('walks every page in the unpaged order, with ties on created_at', async () => {
    for (let n = 0; n < 11; n++) insert(`2026-01-0${1 + (n % 3)}T00:00:00.000Z`);
    const all = ((await (await get('')).json()) as Array<{ id: number }>).map((i) => i.id);
    expect(await walk('?paged=true&limit=3')).toEqual(all);
  });

  it('defaults to 100 and accepts 200', async () => {
    for (let n = 0; n < 201; n++) insert('2026-01-01T00:00:00.000Z');
    expect((await page('?paged=true')).items).toHaveLength(100);
    const max = await page('?paged=true&limit=200');
    expect(max.items).toHaveLength(200);
    expect(max.next_cursor).not.toBeNull();
  });

  it('rejects limit=201 with 400 naming the maximum', async () => {
    const res = await get('?paged=true&limit=201');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: Array<{ path: unknown[]; message: string }> };
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]?.path).toEqual(['limit']);
    expect(body.issues[0]?.message).toContain('200');
  });

  it.each(['201', '500', '0', 'abc', '-1'])('rejects limit=%s with 400', async (limit) => {
    expect((await get(`?paged=true&limit=${limit}`)).status).toBe(400);
  });

  it.each(['!!!', Buffer.from('nope').toString('base64url'), Buffer.from('{"c":1,"i":"x"}').toString('base64url')])(
    'rejects a malformed cursor',
    async (cursor) => {
      expect((await get(`?paged=true&cursor=${cursor}`)).status).toBe(400);
    },
  );

  it('has no extra empty page on an exact multiple, and null cursor on the last', async () => {
    for (let n = 0; n < 4; n++) insert('2026-01-01T00:00:00.000Z');
    const first = await page('?paged=true&limit=2');
    expect(first.next_cursor).not.toBeNull();
    const second = await page(`?paged=true&limit=2&cursor=${first.next_cursor}`);
    expect(second.items).toHaveLength(2);
    expect(second.next_cursor).toBeNull();
  });

  it('ignores cursor without paged, and returns the whole list without limit', async () => {
    for (let n = 0; n < 3; n++) insert('2026-01-01T00:00:00.000Z');
    const res = await get('?cursor=garbage');
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(3);
    const capped = await get('?limit=1&cursor=garbage');
    expect(capped.status).toBe(200);
    expect(await capped.json()).toHaveLength(1);
  });

  it('combines with the owner filter (padded, mixed case)', async () => {
    for (let n = 0; n < 5; n++) insert('2026-01-01T00:00:00.000Z', n % 2 ? 'Ada@Example.com' : null);
    insert('2026-01-02T00:00:00.000Z', 'ada@example.com');
    const ids = await walk('?paged=true&limit=2&owner=%20ADA@example.com%20');
    expect(ids).toHaveLength(3);
  });

  it('does not skip or repeat rows when an incident is inserted mid-walk', async () => {
    for (let n = 0; n < 4; n++) insert(`2026-01-01T00:00:0${n}.000Z`);
    const first = await page('?paged=true&limit=2');
    const newest = insert('2026-02-01T00:00:00.000Z');
    const second = await page(`?paged=true&limit=2&cursor=${first.next_cursor}`);
    const ids = [...first.items, ...second.items].map((i) => i.id);
    expect(ids).toEqual([4, 3, 2, 1]);
    expect(ids).not.toContain(newest);
  });

  it('includes tags on items', async () => {
    const id = insert('2026-01-01T00:00:00.000Z');
    db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?)').run(id, 'db');
    expect((await page('?paged=true')).items[0]?.tags).toEqual(['db']);
  });
});

describe('keyset index', () => {
  it('serves the paged query without a sort step', () => {
    const plan = db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT id FROM incidents WHERE (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT 101',
      )
      .all('x', 'x', 1) as { detail: string }[];
    const detail = plan.map((p) => p.detail).join(' ');
    expect(detail).toContain('idx_incidents_created_id');
    expect(detail).not.toContain('TEMP B-TREE');
  });
});
