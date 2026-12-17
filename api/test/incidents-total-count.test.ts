import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let app: Hono;
let db: Db;
let svc: number;
let info: ReturnType<typeof vi.spyOn>;

const add = (severity: string, status: string, createdAt: string, resolvedAt: string | null = null) =>
  Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at, resolved_at)
         VALUES (?, 't', ?, ?, ?, ?, ?)`,
      )
      .run(svc, severity, Number(severity.slice(3)), status, createdAt, resolvedAt).lastInsertRowid,
  );
const get = (query = '', headers: Record<string, string> = {}) => app.request(`/incidents${query}`, { headers });
const total = async (query = '') => (await get(query)).headers.get('x-total-count');

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  svc = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('s', 't').lastInsertRowid);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /incidents X-Total-Count', () => {
  it('is 0 on an empty list, bare and paged', async () => {
    const bare = await get();
    expect(bare.status).toBe(200);
    expect(bare.headers.get('x-total-count')).toBe('0');
    expect(await bare.json()).toEqual([]);
    expect(await total('?paged=true')).toBe('0');
  });

  describe('with three incidents', () => {
    beforeEach(() => {
      const a = add('SEV1', 'triggered', daysAgo(3));
      const b = add('SEV2', 'resolved', daysAgo(2), daysAgo(1));
      add('SEV2', 'triggered', daysAgo(1));
      db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?), (?, ?), (?, ?)').run(a, 'db', a, 'eu', b, 'db');
    });

    it('is the number of incidents', async () => {
      const res = await get();
      expect(res.status).toBe(200);
      expect(res.headers.get('x-total-count')).toBe('3');
      expect(await res.json()).toHaveLength(3);
    });

    // offset=10000 returns no rows at all, so the total cannot come from the returned rows.
    it.each(['?limit=2', '?offset=1', '?offset=10000', '?limit=1&offset=1', '?order=asc&limit=1', '?cursor=ignored'])(
      'is counted before paging: %s',
      async (query) => {
        expect(await total(query)).toBe('3');
      },
    );

    it.each([
      ['?paged=true&limit=2', '3'],
      ['?paged=true&limit=1&status=triggered', '2'],
    ])('is the same on every page of %s', async (query, expected) => {
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: Response = await get(`${query}${cursor ? `&cursor=${cursor}` : ''}`);
        expect(res.headers.get('x-total-count')).toBe(expected);
        cursor = ((await res.json()) as { next_cursor: string | null }).next_cursor;
        pages += 1;
      } while (cursor !== null);
      expect(pages).toBe(2);
    });

    it.each([
      ['?status=triggered', '2'],
      ['?status=resolved', '1'],
      ['?severity=SEV1', '1'],
      ['?severity=SEV1&severity=SEV2', '3'],
      [`?created_after=${daysAgo(2)}`, '2'],
      ['?tag=db', '2'],
      ['?tag=db&tag=eu', '1'],
      ['?tag=db&severity=SEV2', '1'],
      ['?tag=nope', '0'],
    ])('is counted after the filters: %s', async (query, expected) => {
      expect(await total(query)).toBe(expected);
    });

    it('leaves out incidents resolved over 30 days ago unless include_old=true', async () => {
      add('SEV2', 'resolved', daysAgo(100), daysAgo(31));
      expect(await total()).toBe('3');
      expect(await total('?paged=true')).toBe('3');
      expect(await total('?include_old=true')).toBe('4');
      expect(await total('?paged=true&include_old=true')).toBe('4');
    });

    // The new incident is older than the one-item page, so the body and its ETag stay the same; only the total moves.
    it.each(['?limit=1', '?paged=true&limit=1'])('is on a 304, as the current total: %s', async (query) => {
      const etag = (await get(query)).headers.get('etag') ?? '';
      add('SEV3', 'triggered', daysAgo(50));
      const res = await get(query, { 'if-none-match': etag });
      expect(res.status).toBe(304);
      expect(res.headers.get('x-total-count')).toBe('4');
    });

    it.each(['?offset=-1', '?paged=true&limit=0', '?paged=true&cursor=!!!', '?responder=a&unassigned=true'])(
      'is absent on a 400: %s',
      async (query) => {
        const res = await get(query);
        expect(res.status).toBe(400);
        expect(res.headers.get('x-total-count')).toBeNull();
      },
    );

    it('adds total= to the paged and legacy info lines', async () => {
      await get('?limit=2');
      await get('?paged=true&limit=2');
      const lines: string[] = info.mock.calls.map((call: unknown[]) => String(call[0]));
      expect(lines.filter((l) => l.startsWith('incidents.list.legacy '))).toEqual(['incidents.list.legacy limit=2 offset=- q_len=- watcher_set=false total=3']);
      expect(lines.filter((l) => l.startsWith('incidents.list paged=true '))).toEqual([
        'incidents.list paged=true order=- limit=2 offset=- returned=2 has_next=true cursor=false q_len=- watcher_set=false total=3',
      ]);
    });
  });
});
