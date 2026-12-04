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

const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
const list = (headers: Record<string, string> = {}, qs = '') => get(`/services/${sid}/alerts${qs}`, headers);
const etagOf = async (qs = '') => (await list({}, qs)).headers.get('etag') as string;

// Opens then resolves an alert per round, with the clock advancing 2h each time.
const addRound = async (i: number) => {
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
};

beforeEach(async () => {
  clock = NOW;
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
  sid = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('a', 'team').lastInsertRowid);
  for (let i = 0; i < 2; i++) await addRound(i);
});

describe('GET /services/:id/alerts ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers a matching If-None-Match with an empty 304', async () => {
    const etag = await etagOf();
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('x-total-count')).toBe('2');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers a mismatch with the full body', async () => {
    const res = await list({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(2);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('matches the strong form, *, and a list', async () => {
    const etag = await etagOf();
    const strong = etag.slice(2);
    expect((await list({ 'if-none-match': strong })).status).toBe(304);
    expect((await list({ 'if-none-match': '*' })).status).toBe(304);
    expect((await list({ 'if-none-match': `W/"nope", ${etag}` })).status).toBe(304);
  });

  it('changes the ETag after a new alert and between orders', async () => {
    const before = await etagOf();
    expect(await etagOf('?order=asc')).not.toBe(before);
    await addRound(2);
    expect(await etagOf()).not.toBe(before);
    expect((await list({ 'if-none-match': before })).status).toBe(200);
  });

  it('keeps 404 and 400 even with a matching If-None-Match', async () => {
    const h = { 'if-none-match': '*' };
    expect((await get('/services/9999/alerts', h)).status).toBe(404);
    expect((await list(h, '?order=bogus')).status).toBe(400);
  });
});
