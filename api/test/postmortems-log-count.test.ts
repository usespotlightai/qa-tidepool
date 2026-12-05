import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;
let clock: Date;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /postmortems log count', () => {
  it('logs count=0 for empty list', async () => {
    const res = await send('GET', '/postmortems');
    expect(res.status).toBe(200);
    const postmortems = await json<unknown[]>(res);
    expect(postmortems).toHaveLength(0);

    // Filter for the postmortems.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortems.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    expect(String(listedCalls[0][0])).toMatch(/^postmortems\.listed count=0 total=0 /);
  });

  it('logs count=3 total=3 for non-empty list', async () => {
    // Create service, incidents, and postmortems
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let n = 0; n < 3; n++) {
      clock = new Date(clock.getTime() + 60_000);
      const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
      await send('POST', `/incidents/${inc}/acknowledge`);
      await send('POST', `/incidents/${inc}/resolve`);
      await send('POST', `/incidents/${inc}/postmortem`);
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/postmortems');
    expect(res.status).toBe(200);
    const postmortems = await json<unknown[]>(res);
    expect(postmortems).toHaveLength(3);

    // Filter for the postmortems.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortems.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    const logLine = String(listedCalls[0][0]);
    expect(logLine).toMatch(/^postmortems\.listed count=3 total=3 /);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    // Create service, incidents, and postmortems
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let n = 0; n < 3; n++) {
      clock = new Date(clock.getTime() + 60_000);
      const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
      await send('POST', `/incidents/${inc}/acknowledge`);
      await send('POST', `/incidents/${inc}/resolve`);
      await send('POST', `/incidents/${inc}/postmortem`);
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/postmortems?limit=2');
    expect(res.status).toBe(200);
    const postmortems = await json<unknown[]>(res);
    expect(postmortems).toHaveLength(2);

    // Filter for the postmortems.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortems.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    const logLine = String(listedCalls[0][0]);
    expect(logLine).toMatch(/^postmortems\.listed count=2 total=3 /);
  });

  it('logs the duration as a whole number of ms on postmortems.listed, last on the line', async () => {
    const res = await send('GET', '/postmortems');
    expect(res.status).toBe(200);
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortems.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    expect(String(listedCalls[0][0])).toMatch(/ ms=\d+$/);
  });

  it('logs the duration as a whole number of ms on postmortems.not_modified with 304 response', async () => {
    // Create service, incident, and postmortem
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    clock = new Date(clock.getTime() + 60_000);
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    await send('POST', `/incidents/${inc}/postmortem`);

    // Clear previous log calls from setup
    logSpy.mockClear();

    // First request to get the ETag
    const res1 = await send('GET', '/postmortems');
    expect(res1.status).toBe(200);
    const etag = res1.headers.get('etag');
    expect(etag).toBeDefined();

    // Clear logs from first request
    logSpy.mockClear();

    // Second request with If-None-Match header to trigger 304
    const res2 = await app.request('/postmortems', {
      method: 'GET',
      headers: { 'if-none-match': etag as string },
    });
    expect(res2.status).toBe(304);

    // Filter for the postmortems.not_modified log
    const notModifiedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortems.not_modified'),
    );
    expect(notModifiedCalls).toHaveLength(1);
    expect(String(notModifiedCalls[0][0])).toMatch(/ ms=\d+$/);
  });
});
