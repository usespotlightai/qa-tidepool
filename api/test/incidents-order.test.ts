import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let svc: number;

const add = (createdAt: string, severity = 'SEV2', rank = 2) =>
  Number(
    db
      .prepare(
        "INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at) VALUES (?, 't', ?, ?, 'triggered', ?)",
      )
      .run(svc, severity, rank, createdAt).lastInsertRowid,
  );
const list = async (qs: string) => {
  const res = await app.request(`/incidents?${qs}`);
  expect(res.status).toBe(200);
  return (await res.json()) as { id: number }[];
};
const walk = async (qs: string) => {
  const out: number[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const res = await app.request(`/incidents?paged=true&limit=2&${qs}${cursor ? `&cursor=${cursor}` : ''}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: number }[]; next_cursor: string | null };
    out.push(...body.items.map((r) => r.id));
    cursor = body.next_cursor;
    if (!cursor) break;
  }
  return out;
};

let i1: number, i2: number, i3: number, i4: number, i5: number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-03-10T00:00:00Z') });
  svc = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('s', 't').lastInsertRowid);
  i1 = add('2026-03-01T00:00:00.000Z');
  i2 = add('2026-03-02T00:00:00.000Z', 'SEV1', 1);
  i3 = add('2026-03-02T00:00:00.000Z'); // ties with i2
  i4 = add('2026-03-03T00:00:00.000Z', 'SEV1', 1);
  i5 = add('2026-03-04T00:00:00.000Z');
});

describe('GET /incidents order', () => {
  it('asc returns oldest first, ties by id asc', async () => {
    expect((await list('order=asc')).map((r) => r.id)).toEqual([i1, i2, i3, i4, i5]);
  });

  it('desc and no order are identical, newest first', async () => {
    const desc = (await list('order=desc')).map((r) => r.id);
    expect(desc).toEqual([i5, i4, i3, i2, i1]);
    expect((await list('')).map((r) => r.id)).toEqual(desc);
  });

  it('asc with limit returns the oldest N', async () => {
    expect((await list('order=asc&limit=2')).map((r) => r.id)).toEqual([i1, i2]);
  });

  it('pages through every row once in asc order', async () => {
    expect(await walk('order=asc')).toEqual([i1, i2, i3, i4, i5]);
  });

  it('pages through every row once in desc order', async () => {
    expect(await walk('order=desc')).toEqual([i5, i4, i3, i2, i1]);
    expect(await walk('')).toEqual([i5, i4, i3, i2, i1]);
  });

  it('combines with filters', async () => {
    expect((await list('order=asc&severity=SEV1')).map((r) => r.id)).toEqual([i2, i4]);
    expect(await walk('order=asc&severity=SEV1')).toEqual([i2, i4]);
  });

  it.each(['order=up', 'order=ASC', 'order=', 'order=asc&order=desc'])('rejects %s with 400 naming order', async (qs) => {
    const res = await app.request(`/incidents?${qs}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body)).toContain('order');
  });
});
