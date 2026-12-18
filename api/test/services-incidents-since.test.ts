import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let svc: number;
let other: number;

const addService = (name: string) =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 't').lastInsertRowid);
const addIncident = (s: number, createdAt: string, severity = 'SEV2', status = 'triggered') =>
  Number(
    db
      .prepare('INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(s, 't', severity, Number(severity.slice(3)), status, createdAt).lastInsertRowid,
  );
const get = async (qs: string, id = svc) => {
  const res = await app.request(`/services/${id}/incidents?${qs}`);
  const body = (await res.json()) as unknown;
  return { res, body, ids: Array.isArray(body) ? (body as { id: number }[]).map((r) => r.id) : [], total: res.headers.get('X-Total-Count') };
};

const T1 = '2026-03-01T00:00:00.000Z';
const T2 = '2026-03-02T00:00:00.000Z';
const T3 = '2026-03-03T00:00:00.000Z';
let a: number, b: number, c: number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db);
  svc = addService('s');
  other = addService('o');
  a = addIncident(svc, T1, 'SEV1', 'resolved');
  b = addIncident(svc, T2, 'SEV2');
  c = addIncident(svc, T3, 'SEV1');
  addIncident(other, T3);
});

describe('GET /services/:id/incidents ?since=', () => {
  it('is inclusive at the boundary and excludes earlier incidents', async () => {
    const r = await get(`since=${T2}`);
    expect(r.ids).toEqual([c, b]);
    expect(r.total).toBe('2');
  });
  it('normalises an offset to UTC', async () => {
    const r = await get(`since=${encodeURIComponent('2026-03-02T02:00:00+02:00')}`);
    expect(r.ids).toEqual([c, b]);
  });
  it('counts only matches, ignoring limit and offset', async () => {
    const r = await get(`since=${T1}&limit=1&offset=1`);
    expect(r.ids).toEqual([b]);
    expect(r.total).toBe('3');
  });
  it('combines with status and severity', async () => {
    expect((await get(`since=${T2}&severity=SEV1`)).ids).toEqual([c]);
    const r = await get(`since=${T1}&status=resolved`);
    expect(r.ids).toEqual([a]);
    expect((await get(`since=${T2}&status=resolved`)).total).toBe('0');
  });
  it('returns 200 [] and count 0 when since is after every incident', async () => {
    const r = await get('since=2027-01-01T00:00:00Z');
    expect(r.res.status).toBe(200);
    expect(r.body).toEqual([]);
    expect(r.total).toBe('0');
  });
  it.each([['bad', 'since=nope'], ['no offset', 'since=2026-03-02T00:00:00'], ['empty', 'since='], ['repeated', `since=${T1}&since=${T2}`]])(
    '400 for %s since',
    async (_n, qs) => {
      const r = await get(qs);
      expect(r.res.status).toBe(400);
      expect(r.total).toBeNull();
      expect(JSON.stringify(r.body)).toContain('since');
    },
  );
  it('404 for an unknown service wins over a bad since', async () => {
    const r = await get('since=nope', 9999);
    expect(r.res.status).toBe(404);
  });
});
