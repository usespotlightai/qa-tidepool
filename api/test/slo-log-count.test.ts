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
  logSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /slo log count', () => {
  it('logs count=0 total=0 for empty list', async () => {
    const res = await send('GET', '/slo');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(0);

    // Filter for the slo.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('slo.list'),
    );
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toMatch(/^slo\.list .* count=0 total=0 ms=\d+$/);
  });

  it('logs count=2 total=2 for non-empty list', async () => {
    // Create two services
    await send('POST', '/services', { name: 'checkout', owner_team: 'platform' });
    await send('POST', '/services', { name: 'billing', owner_team: 'platform' });

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/slo');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(2);

    // Filter for the slo.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('slo.list'),
    );
    expect(listCalls).toHaveLength(1);
    const logLine = String(listCalls[0][0]);
    expect(logLine).toMatch(/^slo\.list .* count=2 total=2 ms=\d+$/);
  });

  it('logs count=1 total=2 with limit=1', async () => {
    // Create two services
    await send('POST', '/services', { name: 'checkout', owner_team: 'platform' });
    await send('POST', '/services', { name: 'billing', owner_team: 'platform' });

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/slo?limit=1');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(1);

    // Filter for the slo.list log
    const listCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('slo.list'),
    );
    expect(listCalls).toHaveLength(1);
    const logLine = String(listCalls[0][0]);
    expect(logLine).toMatch(/^slo\.list .* count=1 total=2 ms=\d+$/);
  });
});
