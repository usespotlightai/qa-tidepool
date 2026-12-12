import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

type Summary = { count: number; median_seconds: number | null; p90_seconds: number | null };
type Report = {
  from: string;
  to: string;
  services: Array<{ service_id: number; owner_team: string; incident_count: number; mtta: Summary; mttr: Summary }>;
  teams: Array<{ team: string; incident_count: number; mtta: Summary; mttr: Summary }>;
};

const NOW = new Date('2026-03-31T00:00:00.000Z');
let app: Hono;
let db: Db;
let a: number;
let b: number;
let c: number;

const addService = (name: string, team: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, team).lastInsertRowid);

const addIncident = (s: number, created: string, ack: string | null = null, res: string | null = null): void => {
  db.prepare(
    `INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, resolved_at)
     VALUES (?, 't', 'SEV3', 'triggered', ?, ?, ?)`,
  ).run(s, created, ack, res);
};

const addWindow = (s: number, starts: string, ends: string, canceled: string | null = null): void => {
  db.prepare(
    `INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, canceled_at, created_at, updated_at)
     VALUES (?, 'm', ?, ?, ?, ?, ?)`,
  ).run(s, starts, ends, canceled, starts, starts);
};

const get = async (q = ''): Promise<Response> => app.request(`/reports/response-times${q}`);
const report = async (q = ''): Promise<Report> => {
  const res = await get(q);
  expect(res.status).toBe(200);
  return (await res.json()) as Report;
};
const RANGE = '?from=2026-03-01T00:00:00Z&to=2026-03-10T00:00:00Z';

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  a = addService('alpha', 'red');
  b = addService('beta', 'red');
  c = addService('gamma', 'blue');
});

describe('GET /reports/response-times', () => {
  it('defaults to the previous 30 days', async () => {
    const body = await report();
    expect(body.to).toBe('2026-03-31T00:00:00.000Z');
    expect(body.from).toBe('2026-03-01T00:00:00.000Z');
  });

  it('days sets the window length from the injected clock', async () => {
    expect((await report('?days=7')).from).toBe('2026-03-24T00:00:00.000Z');
  });

  it.each([
    ['1', '2026-03-30T00:00:00.000Z'],
    ['90', '2025-12-31T00:00:00.000Z'],
  ])('accepts days=%s', async (d, from) => {
    expect((await report(`?days=${d}`)).from).toBe(from);
  });

  it('an explicit from wins over days', async () => {
    expect((await report('?days=7&from=2026-03-01T00:00:00Z')).from).toBe('2026-03-01T00:00:00.000Z');
  });

  it.each(['0', '91', '-1', '1.5', 'abc', ''])('400 on days=%s', async (d) => {
    const res = await get(`?days=${d}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });

  it('computes median and p90 and includes every service', async () => {
    addIncident(a, '2026-03-02T00:00:00.000Z', '2026-03-02T00:01:00.000Z', '2026-03-02T01:00:00.000Z');
    addIncident(a, '2026-03-03T00:00:00.000Z', '2026-03-03T00:03:00.000Z', null);
    const r = await report(RANGE);
    expect(r.from).toBe('2026-03-01T00:00:00.000Z');
    expect(r.services.map((s) => s.service_id)).toEqual([a, b, c]);
    expect(r.services[0]).toMatchObject({
      incident_count: 2,
      mtta: { count: 2, median_seconds: 120, p90_seconds: 180 },
      mttr: { count: 1, median_seconds: 3600, p90_seconds: 3600 },
    });
    expect(r.services[1]?.mtta).toEqual({ count: 0, median_seconds: null, p90_seconds: null });
    expect(r.teams.map((t) => t.team)).toEqual(['blue', 'red']);
    expect(r.teams[1]?.incident_count).toBe(2);
  });

  it('pools team samples across services', async () => {
    addIncident(a, '2026-03-02T00:00:00.000Z', '2026-03-02T00:00:10.000Z');
    addIncident(b, '2026-03-02T00:00:00.000Z', '2026-03-02T00:00:30.000Z');
    const r = await report(RANGE);
    expect(r.teams[1]?.mtta).toEqual({ count: 2, median_seconds: 20, p90_seconds: 30 });
  });

  it('range is inclusive on created_at; resolved after to still counts; created before from does not', async () => {
    addIncident(a, '2026-03-01T00:00:00.000Z', null, '2026-03-01T00:00:10.000Z');
    addIncident(a, '2026-03-10T00:00:00.000Z', null, '2026-03-12T00:00:00.000Z');
    addIncident(a, '2026-02-28T23:59:59.999Z', null, '2026-03-02T00:00:00.000Z');
    addIncident(a, '2026-03-10T00:00:00.001Z', null, '2026-03-11T00:00:00.000Z');
    const r = await report(RANGE);
    expect(r.services[0]?.incident_count).toBe(2);
    expect(r.services[0]?.mttr).toEqual({ count: 2, median_seconds: 86405, p90_seconds: 172800 });
  });

  it('subtracts maintenance fully and partly inside, per service only', async () => {
    addIncident(a, '2026-03-02T00:00:00.000Z', null, '2026-03-02T01:00:00.000Z');
    addIncident(b, '2026-03-02T00:00:00.000Z', null, '2026-03-02T01:00:00.000Z');
    addWindow(a, '2026-03-02T00:10:00.000Z', '2026-03-02T00:20:00.000Z');
    addWindow(a, '2026-03-01T23:50:00.000Z', '2026-03-02T00:05:00.000Z');
    const r = await report(RANGE);
    expect(r.services[0]?.mttr.median_seconds).toBe(3600 - 600 - 300);
    expect(r.services[1]?.mttr.median_seconds).toBe(3600);
  });

  it('counts a window canceled while active up to canceled_at, and never-started canceled for nothing', async () => {
    addIncident(a, '2026-03-02T00:00:00.000Z', null, '2026-03-02T01:00:00.000Z');
    addIncident(b, '2026-03-02T00:00:00.000Z', null, '2026-03-02T01:00:00.000Z');
    addWindow(a, '2026-03-02T00:10:00.000Z', '2026-03-02T00:50:00.000Z', '2026-03-02T00:30:00.000Z');
    addWindow(b, '2026-03-02T00:10:00.000Z', '2026-03-02T00:50:00.000Z', '2026-03-02T00:05:00.000Z');
    const r = await report(RANGE);
    expect(r.services[0]?.mttr.median_seconds).toBe(3600 - 1200);
    expect(r.services[1]?.mttr.median_seconds).toBe(3600);
  });

  it('filters by team, service_id and both', async () => {
    addIncident(a, '2026-03-02T00:00:00.000Z');
    expect((await report(`${RANGE}&team=red`)).services.map((s) => s.service_id)).toEqual([a, b]);
    expect((await report(`${RANGE}&service_id=${c}`)).teams.map((t) => t.team)).toEqual(['blue']);
    expect((await report(`${RANGE}&team=red&service_id=${c}`)).services).toEqual([]);
    expect((await report(`${RANGE}&team=Red`)).services).toEqual([]);
    expect((await report(`${RANGE}&team=red&service_id=${b}`)).services.map((s) => s.service_id)).toEqual([b]);
  });

  it('defaults to the last 30 days from the injected clock', async () => {
    const r = await report();
    expect(r.to).toBe('2026-03-31T00:00:00.000Z');
    expect(r.from).toBe('2026-03-01T00:00:00.000Z');
  });

  it.each([
    '?from=2026-03-10T00:00:01Z&to=2026-03-10T00:00:00Z',
    '?from=nope',
    '?from=2026-03-01T00:00:00',
    '?service_id=0',
    '?service_id=abc',
    '?team=',
  ])('400 for %s', async (q) => {
    expect((await get(q)).status).toBe(400);
  });

  it('leaves per-service GET /metrics metrics unchanged', async () => {
    addIncident(a, '2026-03-02T00:00:00.000Z', '2026-03-02T00:01:00.000Z', '2026-03-02T01:00:00.000Z');
    const res = await app.request('/metrics?from=2026-03-01T00:00:00Z&to=2026-03-10T00:00:00Z');
    const body = (await res.json()) as { services: Array<Record<string, unknown>> };
    expect(body.services[0]).toEqual({
      service_id: a,
      service_name: 'alpha',
      incident_count: 1,
      mtta_seconds: 60,
      mttr_seconds: 3600,
    });
  });
});
