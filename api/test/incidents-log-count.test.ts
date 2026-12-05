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

describe('GET /incidents log count', () => {
  it('logs count=0 for empty list', async () => {
    const res = await send('GET', '/incidents');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(0);

    // Filter for the incidents.list log (with trailing space to avoid matching incidents.list.legacy)
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('incidents.list '),
    );
    expect(listedCalls).toHaveLength(1);
    expect(String(listedCalls[0][0])).toMatch(/ count=0 ms=\d+$/);
  });

  it('logs count=3 for non-empty list', async () => {
    // Create service and 3 incidents
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let i = 0; i < 3; i++) {
      await send('POST', '/incidents', { service_id: svc, title: `incident ${i}`, severity: 'SEV1' });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/incidents');
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(3);

    // Filter for the incidents.list log (with trailing space to avoid matching incidents.list.legacy)
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('incidents.list '),
    );
    expect(listedCalls).toHaveLength(1);
    expect(String(listedCalls[0][0])).toMatch(/ count=3 ms=\d+$/);
  });

  it('logs count=2 for paged list with limit=2', async () => {
    // Create service and 3 incidents
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let i = 0; i < 3; i++) {
      await send('POST', '/incidents', { service_id: svc, title: `incident ${i}`, severity: 'SEV1' });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/incidents?paged=true&limit=2');
    expect(res.status).toBe(200);
    const data = await json<{ items: unknown[] }>(res);
    expect(data.items).toHaveLength(2);

    // Filter for the incidents.list log (with trailing space to avoid matching incidents.list.legacy)
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('incidents.list '),
    );
    expect(listedCalls).toHaveLength(1);
    expect(String(listedCalls[0][0])).toMatch(/ count=2 ms=\d+$/);
  });

  it('logs ms as a whole number for bare and paged lists', async () => {
    for (const path of ['/incidents', '/incidents?paged=true&limit=2']) {
      logSpy.mockClear();
      const res = await send('GET', path);
      expect(res.status).toBe(200);
      const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).startsWith('incidents.list '),
      );
      expect(listedCalls).toHaveLength(1);
      const match = / ms=(\d+)$/.exec(String(listedCalls[0][0]));
      expect(match).not.toBeNull();
      expect(Number.isInteger(Number(match?.[1]))).toBe(true);
    }
  });
});
