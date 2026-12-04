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
const total = async (path: string) => (await get(path)).headers.get('X-Total-Count');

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

describe('GET /services/:id/alerts offset', () => {
  it('offset=0 returns everything', async () => {
    expect(await ids(`/services/${sid}/alerts?offset=0`)).toEqual([3, 2, 1]);
  });

  it('offset=1 skips the newest', async () => {
    expect(await ids(`/services/${sid}/alerts?offset=1`)).toEqual([2, 1]);
  });

  it('offset applies after order', async () => {
    expect(await ids(`/services/${sid}/alerts?offset=1&order=asc`)).toEqual([2, 3]);
  });

  it('offset applies after since', async () => {
    const since = encodeURIComponent(iso(HOUR));
    expect(await ids(`/services/${sid}/alerts?offset=1&since=${since}`)).toEqual([2]);
  });

  it('offset applies before limit', async () => {
    expect(await ids(`/services/${sid}/alerts?offset=1&limit=1`)).toEqual([2]);
  });

  it('offset=10000 is accepted and returns nothing', async () => {
    const res = await get(`/services/${sid}/alerts?offset=10000`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it.each(['10001', '-1', '1.5'])('rejects offset=%s with 400 naming the bounds', async (v) => {
    const res = await get(`/services/${sid}/alerts?offset=${v}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues.map((i) => i.message).join()).toContain('between 0 and 10000');
    expect(res.headers.get('X-Total-Count')).toBeNull();
  });

  it('rejects a non-numeric offset with 400', async () => {
    expect((await get(`/services/${sid}/alerts?offset=abc`)).status).toBe(400);
  });

  it('X-Total-Count ignores offset', async () => {
    expect(await total(`/services/${sid}/alerts?offset=1`)).toBe('3');
  });

  it('still 404s for an unknown service with a valid offset', async () => {
    expect((await get('/services/99/alerts?offset=1')).status).toBe(404);
  });

  it('without offset is unchanged', async () => {
    expect(await ids(`/services/${sid}/alerts`)).toEqual([3, 2, 1]);
    expect(await total(`/services/${sid}/alerts`)).toBe('3');
  });
});
