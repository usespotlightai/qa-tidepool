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
const addIncident = (svc: number, createdAt: string, over: Record<string, string | null> = {}) => {
  const v = { status: 'triggered', responder: null, owner_email: null, ...over };
  return Number(
    db
      .prepare(
        "INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at, responder, owner_email, owner_name) VALUES (?, 't', 'SEV2', 2, ?, ?, ?, ?, ?)",
      )
      .run(svc, v.status, createdAt, v.responder, v.owner_email, v.owner_email && 'Ann').lastInsertRowid,
  );
};
const ids = async (qs: string) => {
  const res = await app.request(`/incidents?${qs}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: number }[]).map((r) => r.id).sort((a, b) => a - b);
};
const bad = async (qs: string) => {
  const res = await app.request(`/incidents?${qs}`);
  expect(res.status).toBe(400);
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
  a = addIncident(svcA, T1);
  b = addIncident(svcA, T2);
  c = addIncident(svcB, T3);
});

describe('GET /incidents created_after / created_before', () => {
  it('is inclusive at both bounds', async () => {
    expect(await ids(`created_after=${T2}`)).toEqual([b, c]);
    expect(await ids(`created_before=${T2}`)).toEqual([a, b]);
    expect(await ids(`created_after=${T1}&created_before=${T3}`)).toEqual([a, b, c]);
  });

  it('allows after == before and returns the exact instant', async () => {
    expect(await ids(`created_after=${T2}&created_before=${T2}`)).toEqual([b]);
  });

  it('normalises offsets (encoded + as %2B) to UTC', async () => {
    expect(await ids('created_after=2026-03-02T02:00:00%2B02:00')).toEqual([b, c]);
    expect(await ids('created_before=2026-03-01T22:00:00-02:00')).toEqual([a, b]);
    expect(await ids('created_before=2026-03-01T21:59:00-02:00')).toEqual([a]);
  });

  it('combines with the other filters', async () => {
    const d = addIncident(svcA, T3, { status: 'resolved', owner_email: 'Ann@Example.com', responder: 'ann' });
    expect(await ids(`created_after=${T2}&service_id=${svcA}`)).toEqual([b, d]);
    expect(await ids(`created_after=${T2}&status=resolved`)).toEqual([d]);
    expect(await ids(`created_after=${T2}&owner=%20ann@example.COM%20`)).toEqual([d]);
    expect(await ids(`created_before=${T2}&responder=ANN`)).toEqual([]);
  });

  it('combines with tag', async () => {
    db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?)').run(b, 'x');
    db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?)').run(c, 'x');
    expect(await ids(`created_after=${T3}&tag=x`)).toEqual([c]);
  });

  it('400 names the field on a bad value or a missing offset', async () => {
    expect(await bad('created_after=nope')).toContain('created_after');
    expect(await bad('created_before=nope')).toContain('created_before');
    expect(await bad('created_after=2026-03-01T00:00:00')).toContain('created_after');
    expect(await bad('created_before=2026-03-01')).toContain('created_before');
    expect(await bad('created_after=2026-03-01T00:00:00+02:00')).toContain('created_after');
    expect(await bad('created_after=')).toContain('created_after');
  });

  it('400 on a repeated param', async () => {
    expect(await bad(`created_after=${T1}&created_after=${T2}`)).toContain('created_after');
  });

  it('400 when after > before, naming created_after', async () => {
    const body = await bad(`created_after=${T3}&created_before=${T1}`);
    expect(body).toContain('created_after');
    expect(body).toContain('invalid request');
  });
});
