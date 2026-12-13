import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import type { VolumeWeek } from '../src/domain/volume.js';

type Body = { from: string; to: string; weeks: VolumeWeek[] };

const NOW = new Date('2026-11-30T12:00:00.000Z');
let app: Hono;
let db: Db;
let a: number;
let b: number;

const addService = (name: string, team: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, team).lastInsertRowid);

const addIncident = (serviceId: number, created: string, severity = 'SEV2'): void => {
  db.prepare(
    `INSERT INTO incidents (service_id, title, severity, status, created_at)
     VALUES (?, 't', ?, 'triggered', ?)`,
  ).run(serviceId, severity, created);
};

const get = async (query = ''): Promise<Response> => app.request(`/reports/volume${query}`);
const ok = async (query = ''): Promise<Body> => {
  const res = await get(query);
  expect(res.status).toBe(200);
  return (await res.json()) as Body;
};

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  a = addService('alpha', 'red');
  b = addService('beta', 'blue');
});

describe('GET /reports/volume', () => {
  it('defaults to the injected clock and the previous 30 days', async () => {
    const body = await ok();
    expect(body.to).toBe('2026-11-30T12:00:00.000Z');
    expect(body.from).toBe('2026-10-31T12:00:00.000Z');
    expect(body.weeks[0]?.week_start).toBe('2026-10-26');
    expect(body.weeks.at(-1)?.week_start).toBe('2026-11-30');
  });

  it('days sets the window length from the injected clock', async () => {
    const body = await ok('?days=7');
    expect(body.to).toBe('2026-11-30T12:00:00.000Z');
    expect(body.from).toBe('2026-11-23T12:00:00.000Z');
  });

  it.each([
    ['1', '2026-11-29T12:00:00.000Z'],
    ['90', '2026-09-01T12:00:00.000Z'],
  ])('accepts days=%s', async (d, from) => {
    expect((await ok(`?days=${d}`)).from).toBe(from);
  });

  it('an explicit from wins over days', async () => {
    const body = await ok('?days=7&from=2026-11-01T00:00:00Z');
    expect(body.from).toBe('2026-11-01T00:00:00.000Z');
  });

  it.each(['0', '91', '-1', '1.5', 'abc', ''])('400 on days=%s', async (d) => {
    const res = await get(`?days=${d}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });

  it('counts by severity, excludes incidents outside the range, normalises offsets', async () => {
    addIncident(a, '2026-11-23T00:00:00.000Z', 'SEV1');
    addIncident(a, '2026-11-24T00:00:00.000Z', 'SEV3');
    addIncident(a, '2026-11-24T01:00:00.000Z', 'SEV3');
    addIncident(a, '2026-11-01T00:00:00.000Z', 'SEV4');
    const body = await ok('?from=2026-11-23T02:00:00%2B02:00&to=2026-11-30T00:00:00Z');
    expect(body.from).toBe('2026-11-23T00:00:00.000Z');
    expect(body.weeks).toEqual([
      { week_start: '2026-11-23', total: 3, by_severity: { SEV1: 1, SEV2: 0, SEV3: 2, SEV4: 0 } },
      { week_start: '2026-11-30', total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } },
    ]);
  });

  it('counts incidents exactly at from and to', async () => {
    addIncident(a, '2026-11-25T10:00:00.000Z');
    addIncident(a, '2026-11-26T10:00:00.000Z');
    const body = await ok('?from=2026-11-25T10:00:00Z&to=2026-11-26T10:00:00Z');
    expect(body.weeks[0]?.total).toBe(2);
  });

  it('filters by team and service_id', async () => {
    addIncident(a, '2026-11-24T00:00:00.000Z');
    addIncident(b, '2026-11-24T00:00:00.000Z');
    addIncident(b, '2026-11-25T00:00:00.000Z');
    const range = 'from=2026-11-23T00:00:00Z&to=2026-11-29T00:00:00Z';
    expect((await ok(`?${range}&team=blue`)).weeks[0]?.total).toBe(2);
    expect((await ok(`?${range}&team=Blue`)).weeks[0]?.total).toBe(0);
    expect((await ok(`?${range}&service_id=${a}`)).weeks[0]?.total).toBe(1);
    expect((await ok(`?${range}&team=blue&service_id=${a}`)).weeks[0]?.total).toBe(0);
  });

  it('returns zero-filled weeks for unknown team or service_id', async () => {
    addIncident(a, '2026-11-24T00:00:00.000Z');
    const range = 'from=2026-11-23T00:00:00Z&to=2026-11-29T00:00:00Z';
    expect((await ok(`?${range}&team=nope`)).weeks[0]?.total).toBe(0);
    expect((await ok(`?${range}&service_id=999`)).weeks[0]?.total).toBe(0);
  });

  it.each([
    ['from after to', '?from=2026-11-30T00:00:00Z&to=2026-11-29T00:00:00Z'],
    ['bad datetime', '?from=yesterday'],
    ['datetime without offset', '?from=2026-11-01T00:00:00'],
    ['non-numeric service_id', '?service_id=abc'],
    ['empty team', '?team='],
  ])('400 on %s', async (_name, query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
  });
});

describe('GET /reports/volume logging', () => {
  let logSpy: MockInstance<typeof console.log>;
  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => logSpy.mockRestore());

  const volumeLines = (): string[] =>
    logSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('reports/volume'));

  it('logs the duration in whole ms on success', async () => {
    await ok();
    const lines = volumeLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^reports\/volume .* total=\d+ ms=\d+$/);
  });

  it('logs no volume line on a 400', async () => {
    expect((await get('?days=0')).status).toBe(400);
    expect(volumeLines()).toHaveLength(0);
  });
});
