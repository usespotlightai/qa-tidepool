import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let svcA: number;
let svcB: number;

const addService = (name: string) =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 't').lastInsertRowid);
const addIncident = (svc: number, createdAt: string, severity = 'SEV2') =>
  Number(
    db
      .prepare(
        "INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at) VALUES (?, 't', ?, ?, 'triggered', ?)",
      )
      .run(svc, severity, Number(severity.slice(3)), createdAt).lastInsertRowid,
  );
const ids = async (qs: string) => {
  const res = await app.request(`/incidents?${qs}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: number }[]).map((r) => r.id);
};
const bad = async (qs: string) => {
  const res = await app.request(`/incidents?${qs}`);
  expect(res.status).toBe(400);
  expect(res.headers.get('X-Total-Count')).toBeNull();
  return JSON.stringify(await res.json());
};

const T1 = '2026-03-01T00:00:00.000Z';
const T2 = '2026-03-02T00:00:00.000Z';
const T3 = '2026-03-03T00:00:00.000Z';
let a: number, b: number, c: number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = openDb(':memory:');
  app = createApp(db);
  svcA = addService('checkout');
  svcB = addService('search');
  a = addIncident(svcA, T1, 'SEV1');
  b = addIncident(svcA, T2, 'SEV2');
  c = addIncident(svcB, T3, 'SEV2');
});

describe('GET /incidents since', () => {
  it('is inclusive and excludes earlier incidents', async () => {
    expect(await ids(`since=${T2}`)).toEqual([c, b]);
    expect(await ids('since=2026-03-02T00:00:00.001Z')).toEqual([c]);
  });

  it('normalises an offset', async () => {
    expect(await ids('since=2026-03-02T02:00:00%2B02:00')).toEqual([c, b]);
  });

  it('combines with other filters and order', async () => {
    expect(await ids(`since=${T1}&severity=SEV2&service_id=${svcA}`)).toEqual([b]);
    expect(await ids(`since=${T2}&order=asc`)).toEqual([b, c]);
  });

  it('works with paged=true when resent on page 2', async () => {
    const r1 = await app.request(`/incidents?since=${T2}&paged=true&limit=1`);
    const p1 = (await r1.json()) as { items: { id: number }[]; next_cursor: string };
    expect(p1.items.map((i) => i.id)).toEqual([c]);
    const r2 = await app.request(`/incidents?since=${T2}&paged=true&limit=1&cursor=${encodeURIComponent(p1.next_cursor)}`);
    const p2 = (await r2.json()) as { items: { id: number }[]; next_cursor: string | null };
    expect(p2.items.map((i) => i.id)).toEqual([b]);
    expect(p2.next_cursor).toBeNull();
  });

  it('with created_after the later bound wins', async () => {
    expect(await ids(`since=${T1}&created_after=${T3}`)).toEqual([c]);
    expect(await ids(`since=${T3}&created_after=${T1}`)).toEqual([c]);
  });

  it('is a 400 naming since when later than created_before', async () => {
    expect(await bad(`since=${T3}&created_before=${T1}`)).toContain('since');
  });

  it('is a 400 naming since on bad values', async () => {
    for (const qs of ['since=garbage', 'since=2026-03-02T00:00:00', 'since=', `since=${T1}&since=${T2}`]) {
      expect(await bad(qs)).toContain('since');
    }
  });
});
