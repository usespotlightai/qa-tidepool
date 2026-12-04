import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (offset: number): string => new Date(NOW.getTime() + offset).toISOString();

let app: Hono;
let db: Db;
let clock: Date;
let sid: number;

const get = (path: string) => app.request(path);
const ids = async (path: string) => ((await (await get(path)).json()) as { id: number }[]).map((a) => a.id);

// Opens then resolves an alert per round, with the clock advancing 2h each time.
beforeEach(async () => {
  clock = NOW;
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
  sid = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('a', 'team').lastInsertRowid);
  for (let i = 0; i < 3; i++) {
    const start = i * 2 * HOUR;
    const inc = Number(
      db
        .prepare('INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(sid, 't', 'SEV1', 'triggered', iso(start - 30 * MIN)).lastInsertRowid,
    );
    clock = new Date(NOW.getTime() + start);
    await get(`/services/${sid}/slo`);
    db.prepare('UPDATE incidents SET resolved_at = ?, status = ? WHERE id = ?').run(iso(start - 20 * MIN), 'resolved', inc);
    clock = new Date(NOW.getTime() + start + HOUR);
    await get(`/services/${sid}/slo`);
  }
});

describe('GET /services/:id/alerts order', () => {
  it('defaults to newest first', async () => {
    expect(await ids(`/services/${sid}/alerts`)).toEqual([3, 2, 1]);
  });

  it('order=desc is newest first', async () => {
    expect(await ids(`/services/${sid}/alerts?order=desc`)).toEqual([3, 2, 1]);
  });

  it('order=asc is oldest first', async () => {
    expect(await ids(`/services/${sid}/alerts?order=asc`)).toEqual([1, 2, 3]);
  });

  it('combines with since', async () => {
    const since = encodeURIComponent(iso(HOUR));
    expect(await ids(`/services/${sid}/alerts?order=asc&since=${since}`)).toEqual([2, 3]);
  });

  it.each(['bogus', 'ASC', ''])('rejects order=%s with 400', async (v) => {
    const res = await get(`/services/${sid}/alerts?order=${v}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });

  it('still 404s for an unknown service with a valid order', async () => {
    expect((await get('/services/99/alerts?order=asc')).status).toBe(404);
  });
});
