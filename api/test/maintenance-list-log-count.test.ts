import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /maintenance log count', () => {
  it('logs count=0 total=0 for empty list', async () => {
    const res = await send('GET', '/maintenance');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(0);

    // Filter for the maintenance.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('maintenance.list '),
    );
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toMatch(/ count=0 total=0 ms=\d+$/);
  });

  it('logs count=3 total=3 for non-empty list', async () => {
    // Create service
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;

    // Create 3 maintenance windows starting after the fixed now (2026-06-15T12:00:00Z)
    const now = new Date('2026-06-15T12:00:00Z');
    const startBase = new Date(now.getTime() + 24 * 3_600_000); // next day
    for (let i = 0; i < 3; i++) {
      const starts_at = new Date(startBase.getTime() + i * 2 * 3_600_000).toISOString();
      const ends_at = new Date(startBase.getTime() + (i * 2 + 1) * 3_600_000).toISOString();
      await send('POST', `/services/${svc}/maintenance`, {
        title: `Window ${i}`,
        starts_at,
        ends_at,
      });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/maintenance');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(3);

    // Filter for the maintenance.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('maintenance.list '),
    );
    expect(listCalls).toHaveLength(1);
    const logLine = String(listCalls[0][0]);
    expect(logLine).toMatch(/ count=3 total=3 ms=\d+$/);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    // Create service
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;

    // Create 3 maintenance windows starting after the fixed now (2026-06-15T12:00:00Z)
    const now = new Date('2026-06-15T12:00:00Z');
    const startBase = new Date(now.getTime() + 24 * 3_600_000); // next day
    for (let i = 0; i < 3; i++) {
      const starts_at = new Date(startBase.getTime() + i * 2 * 3_600_000).toISOString();
      const ends_at = new Date(startBase.getTime() + (i * 2 + 1) * 3_600_000).toISOString();
      await send('POST', `/services/${svc}/maintenance`, {
        title: `Window ${i}`,
        starts_at,
        ends_at,
      });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/maintenance?limit=2');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(2);

    // Filter for the maintenance.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('maintenance.list '),
    );
    expect(listCalls).toHaveLength(1);
    const logLine = String(listCalls[0][0]);
    expect(logLine).toMatch(/ count=2 total=3 ms=\d+$/);
  });

  it('logs the duration as a whole number of ms, last on the line', async () => {
    const res = await send('GET', '/maintenance');
    expect(res.status).toBe(200);
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('maintenance.list '),
    );
    expect(listCalls).toHaveLength(1);
    const match = / ms=(\d+)$/.exec(String(listCalls[0][0]));
    expect(match).not.toBeNull();
    const ms = Number(match?.[1]);
    expect(Number.isInteger(ms)).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(0);
  });

  it('logs the time the handler took, rounded to whole ms', async () => {
    // A real handler this small usually takes 0 ms, which a hard-coded ms=0 would also log. Each performance.now()
    // call moves the fake clock on by 42.75 ms, so the handler's two reads are exactly that far apart.
    let t = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 42.75));
    const res = await send('GET', '/maintenance');
    expect(res.status).toBe(200);
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('maintenance.list '),
    );
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toMatch(/ ms=43$/);
  });
});
