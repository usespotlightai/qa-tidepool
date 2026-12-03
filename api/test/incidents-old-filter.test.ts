import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let app: Hono;
let db: Db;
let svc: number;
let n = 0;

const add = (createdAt: string, resolvedAt: string | null, owner: string | null = null) => {
  n += 1;
  return Number(
    db
      .prepare(
        "INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at, resolved_at, owner_email, owner_name) VALUES (?, ?, 'SEV2', 2, ?, ?, ?, ?, ?)",
      )
      .run(svc, `t${n}`, resolvedAt ? 'resolved' : 'triggered', createdAt, resolvedAt, owner, owner && 'Ann').lastInsertRowid,
  );
};
const ids = async (qs = '') => {
  const res = await app.request(`/incidents?${qs}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: number }[]).map((r) => r.id).sort((a, b) => a - b);
};

let old: number, edge: number, recent: number, openOld: number, reopened: number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  svc = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('s', 't').lastInsertRowid);
  old = add(daysAgo(100), daysAgo(31), 'a@x.com');
  edge = add(daysAgo(100), daysAgo(30));
  recent = add(daysAgo(100), daysAgo(29));
  openOld = add(daysAgo(90), null);
  reopened = add(daysAgo(120), null); // reopen clears resolved_at
});

describe('GET /incidents hides old resolved incidents', () => {
  it('hides resolved more than 30 days ago by default; keeps day 30, recent, unresolved and reopened', async () => {
    expect(await ids()).toEqual([edge, recent, openOld, reopened]);
  });

  it('include_old=true shows everything', async () => {
    expect(await ids('include_old=true')).toEqual([old, edge, recent, openOld, reopened]);
  });

  it('rejects other include_old values', async () => {
    for (const v of ['false', '1', '']) {
      expect((await app.request(`/incidents?include_old=${v}`)).status).toBe(400);
    }
  });

  it('combines with other filters', async () => {
    expect(await ids('status=resolved')).toEqual([edge, recent]);
    expect(await ids('status=resolved&include_old=true')).toEqual([old, edge, recent]);
    expect(await ids('owner=a@x.com')).toEqual([]);
    expect(await ids('owner=a@x.com&include_old=true')).toEqual([old]);
  });

  it('pages without short pages and with a correct cursor', async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await app.request(`/incidents?paged=true&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      const body = (await res.json()) as { items: { id: number }[]; next_cursor: string | null };
      if (body.next_cursor !== null) expect(body.items).toHaveLength(2);
      seen.push(...body.items.map((i) => i.id));
      cursor = body.next_cursor;
      pages += 1;
    } while (cursor !== null);
    expect(seen.sort((a, b) => a - b)).toEqual([edge, recent, openOld, reopened]);
    expect(pages).toBe(2);
  });
});
