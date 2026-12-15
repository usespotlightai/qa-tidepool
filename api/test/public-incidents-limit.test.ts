import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addPublicUpdate } from '../src/public-updates.js';

type I = { id: number; title: string; service_id: number };

const DAY = 86_400_000;
const NOW = new Date(Date.UTC(2026, 5, 1, 12));
const ago = (days: number): string => new Date(NOW.getTime() - days * DAY).toISOString();
let app: Hono;
let db: Db;

const mkSvc = (name: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'team').lastInsertRowid);
const mkInc = (service: number, title: string, createdDays: number, opts: { resolvedDays?: number; pub?: boolean } = {}): number => {
  const id = Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, status, created_at, resolved_at, responder, owner_name, owner_email)
         VALUES (?, ?, 'SEV1', ?, ?, ?, 'alice', 'Owner', 'owner@example.com')`,
      )
      .run(
        service,
        title,
        opts.resolvedDays === undefined ? 'triggered' : 'resolved',
        ago(createdDays),
        opts.resolvedDays === undefined ? null : ago(opts.resolvedDays),
      ).lastInsertRowid,
  );
  if (opts.pub !== false) addPublicUpdate(db, id, 'investigating', 'msg', NOW);
  return id;
};
const list = async (q = ''): Promise<I[]> =>
  ((await (await app.request(`/public/incidents${q}`)).json()) as { incidents: I[] }).incidents;
const titles = (l: I[]): string[] => l.map((i) => i.title);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
});

describe('GET /public/incidents ?limit=', () => {
  it('returns the newest N in the existing order', async () => {
    const s = mkSvc('a');
    for (let d = 4; d >= 1; d--) mkInc(s, `i${d}`, d);
    expect(titles(await list())).toEqual(['i1', 'i2', 'i3', 'i4']);
    expect(titles(await list('?limit=2'))).toEqual(['i1', 'i2']);
  });

  it('accepts 1 and 100, and larger than the count returns all', async () => {
    const s = mkSvc('a');
    mkInc(s, 'x', 1);
    mkInc(s, 'y', 2);
    expect(await list('?limit=1')).toHaveLength(1);
    expect(await list('?limit=100')).toHaveLength(2);
  });

  it('limits after the service_id filter', async () => {
    const a = mkSvc('a');
    const b = mkSvc('b');
    mkInc(a, 'a1', 1);
    mkInc(b, 'b2', 2);
    mkInc(b, 'b3', 3);
    expect(titles(await list(`?service_id=${b}&limit=1`))).toEqual(['b2']);
  });

  it('hidden and expired incidents do not count toward the limit', async () => {
    const s = mkSvc('a');
    mkInc(s, 'hidden', 1, { pub: false });
    mkInc(s, 'old', 2, { resolvedDays: 100 });
    mkInc(s, 'shown', 3);
    expect(titles(await list('?limit=1'))).toEqual(['shown']);
  });

  it.each(['0', '101', 'abc', '1.5', '', '-1'])('limit=%s is a 400', async (v) => {
    const res = await app.request(`/public/incidents?limit=${v}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const text = JSON.stringify(await res.json());
    expect(text).toContain('limit');
    expect(text).toContain('between 1 and 100');
  });

  it('a repeated limit is a 400', async () => {
    expect((await app.request('/public/incidents?limit=1&limit=2')).status).toBe(400);
  });

  it('/public/status ignores limit', async () => {
    expect((await app.request('/public/status?limit=5')).status).toBe(200);
  });
});
