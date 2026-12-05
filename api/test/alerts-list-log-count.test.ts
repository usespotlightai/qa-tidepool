import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let logSpy: ReturnType<typeof vi.spyOn>;

const NOW = new Date('2026-06-30T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (offset: number): string => new Date(NOW.getTime() + offset).toISOString();

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (path: string) => app.request(path);

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /services/:id/alerts log count', () => {
  it('logs count=0 total=0 for empty list', async () => {
    // Create service
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/services/${svc}/alerts`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(0);

    // Filter for the alerts.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('alerts.list '),
    );
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toMatch(/ count=0 total=0 ms=\d+$/);
  });

  it('logs count=3 total=3 for non-empty list', async () => {
    // Create service
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;

    // Create 3 incidents, process them through SLO to generate alerts
    let clock = NOW;
    for (let i = 0; i < 3; i++) {
      const start = i * 2 * HOUR;
      const inc = Number(
        db
          .prepare('INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(svc, 't', 'SEV1', 'triggered', iso(start - 30 * MIN)).lastInsertRowid,
      );
      clock = new Date(NOW.getTime() + start);
      app = createApp(db, { now: () => clock });
      await get(`/services/${svc}/slo`);
      db.prepare('UPDATE incidents SET resolved_at = ?, status = ? WHERE id = ?').run(iso(start - 20 * MIN), 'resolved', inc);
      clock = new Date(NOW.getTime() + start + HOUR);
      app = createApp(db, { now: () => clock });
      await get(`/services/${svc}/slo`);
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/services/${svc}/alerts`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(3);

    // Filter for the alerts.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('alerts.list '),
    );
    expect(listCalls).toHaveLength(1);
    const logLine = String(listCalls[0][0]);
    expect(logLine).toMatch(/ count=3 total=3 ms=\d+$/);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    // Create service
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;

    // Create 3 incidents, process them through SLO to generate alerts
    let clock = NOW;
    for (let i = 0; i < 3; i++) {
      const start = i * 2 * HOUR;
      const inc = Number(
        db
          .prepare('INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(svc, 't', 'SEV1', 'triggered', iso(start - 30 * MIN)).lastInsertRowid,
      );
      clock = new Date(NOW.getTime() + start);
      app = createApp(db, { now: () => clock });
      await get(`/services/${svc}/slo`);
      db.prepare('UPDATE incidents SET resolved_at = ?, status = ? WHERE id = ?').run(iso(start - 20 * MIN), 'resolved', inc);
      clock = new Date(NOW.getTime() + start + HOUR);
      app = createApp(db, { now: () => clock });
      await get(`/services/${svc}/slo`);
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/services/${svc}/alerts?limit=2`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(2);

    // Filter for the alerts.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('alerts.list '),
    );
    expect(listCalls).toHaveLength(1);
    const logLine = String(listCalls[0][0]);
    expect(logLine).toMatch(/ count=2 total=3 ms=\d+$/);
  });

  it('logs the handler duration as a whole number of ms', async () => {
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    logSpy.mockClear();
    const res = await send('GET', `/services/${svc}/alerts`);
    expect(res.status).toBe(200);
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) => String(call[0]).startsWith('alerts.list '));
    expect(listCalls).toHaveLength(1);
    const m = / ms=(\d+)$/.exec(String(listCalls[0][0]));
    expect(m).not.toBeNull();
    expect(Number.isInteger(Number(m![1]))).toBe(true);
    expect(Number(m![1])).toBeGreaterThanOrEqual(0);
  });

  it('logs the time the handler took, rounded to whole ms', async () => {
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    logSpy.mockClear();
    // Each performance.now() call moves the fake clock on by 42.75 ms, so the handler's two reads are that far apart.
    let t = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 42.75));
    const res = await send('GET', `/services/${svc}/alerts`);
    expect(res.status).toBe(200);
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) => String(call[0]).startsWith('alerts.list '));
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toMatch(/ ms=43$/);
  });
});
