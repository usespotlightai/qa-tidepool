import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let serviceId: number;

const get = (query: string) => app.request(`/incidents${query}`);

const insert = (createdAt: string, status = 'triggered'): number =>
  Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at)
         VALUES (?, 't', 'SEV2', 1, ?, ?)`,
      )
      .run(serviceId, status, createdAt).lastInsertRowid,
  );

const seed = (count: number) => {
  for (let n = 0; n < count; n++) insert(new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString());
};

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

describe('GET /incidents ?limit= on the bare list', () => {
  it('limit=1 returns the newest incident', async () => {
    seed(3);
    const res = await get('?limit=1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: number }>;
    expect(body.map((i) => i.id)).toEqual([3]);
  });

  it('limit=100 returns exactly 100 of 101', async () => {
    seed(101);
    const res = await get('?limit=100');
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(100);
  });

  it.each(['0', '101', 'abc', '1.5', ''])('limit=%s is a 400 naming the bounds', async (value) => {
    const res = await get(`?limit=${value}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues?: Array<{ path: unknown[]; message: string }> };
    expect(JSON.stringify(body)).toContain('between 1 and 100');
    expect(JSON.stringify(body)).toContain('limit');
  });

  it('a repeated limit is a 400', async () => {
    seed(3);
    expect((await get('?limit=1&limit=2')).status).toBe(400);
  });

  it('without limit returns everything', async () => {
    seed(105);
    expect(await (await get('')).json()).toHaveLength(105);
  });

  it('caps after filtering', async () => {
    seed(3);
    insert('2026-02-01T00:00:00.000Z', 'resolved');
    const body = (await (await get('?status=triggered&limit=2')).json()) as Array<{ status: string }>;
    expect(body).toHaveLength(2);
    expect(body.every((i) => i.status === 'triggered')).toBe(true);
  });

  it('paged=true keeps its 1..200 limit', async () => {
    seed(3);
    expect((await get('?paged=true&limit=150')).status).toBe(200);
    expect((await get('?paged=true&limit=201')).status).toBe(400);
  });
});
