import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const listCalls = () =>
  logSpy.mock.calls.filter((call: unknown[]) => String(call[0]).startsWith('maintenance.service_list '));

const addWindows = async (n: number) => {
  const startBase = new Date('2026-06-16T12:00:00Z').getTime();
  for (let i = 0; i < n; i++) {
    await send('POST', `/services/${svc}/maintenance`, {
      title: `Window ${i}`,
      starts_at: new Date(startBase + i * 2 * 3_600_000).toISOString(),
      ends_at: new Date(startBase + (i * 2 + 1) * 3_600_000).toISOString(),
    });
  }
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  logSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /services/:id/maintenance log', () => {
  it('logs count=0 total=0 and ms for an empty list', async () => {
    const res = await send('GET', `/services/${svc}/maintenance`);
    expect(res.status).toBe(200);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ count=0 total=0 ms=\d+$/);
  });

  it('logs count=3 total=3 for a non-empty list', async () => {
    await addWindows(3);
    logSpy.mockClear();
    const res = await send('GET', `/services/${svc}/maintenance`);
    expect(res.status).toBe(200);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ count=3 total=3 ms=\d+$/);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    await addWindows(3);
    logSpy.mockClear();
    const res = await send('GET', `/services/${svc}/maintenance?limit=2`);
    expect(res.status).toBe(200);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ count=2 total=3 ms=\d+$/);
  });

  it('logs ms as a whole number >= 0', async () => {
    await send('GET', `/services/${svc}/maintenance`);
    const match = / ms=(\d+)$/.exec(String(listCalls()[0][0]));
    expect(match).not.toBeNull();
    const ms = Number(match?.[1]);
    expect(Number.isInteger(ms)).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(0);
  });

  it('logs the handler time rounded to whole ms', async () => {
    let t = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 42.75));
    const res = await send('GET', `/services/${svc}/maintenance`);
    expect(res.status).toBe(200);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ ms=43$/);
  });

  it('also logs ms on a 304', async () => {
    const first = await send('GET', `/services/${svc}/maintenance`);
    const etag = first.headers.get('etag') as string;
    logSpy.mockClear();
    const res = await send('GET', `/services/${svc}/maintenance`, undefined, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ ms=\d+$/);
  });

  it('does not log on a 400', async () => {
    const res = await send('GET', `/services/${svc}/maintenance?bogus=1`);
    expect(res.status).toBe(400);
    expect(listCalls()).toHaveLength(0);
  });
});
