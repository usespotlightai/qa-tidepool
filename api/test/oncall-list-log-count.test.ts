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
const listedLines = () =>
  logSpy.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.startsWith('oncall.listed'));

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /oncall log count', () => {
  it('logs count=0 when no team has a rotation', async () => {
    const res = await send('GET', '/oncall');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(listedLines()).toEqual(['oncall.listed count=0']);
  });

  it('counts only teams whose rotation has started, matching the response', async () => {
    await send('POST', '/services', { name: 'a', owner_team: 'started' });
    await send('POST', '/services', { name: 'b', owner_team: 'later' });
    await send('POST', '/oncall/started/rotation', { people: ['ann', 'bob'], rotation_start: '2026-06-01' });
    await send('POST', '/oncall/later/rotation', { people: ['cat'], rotation_start: '2026-07-01' });
    logSpy.mockClear();

    const res = await send('GET', '/oncall');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { team: string }[];
    expect(body.map((e) => e.team)).toEqual(['started']);
    expect(listedLines()).toEqual(['oncall.listed count=1']);
  });

  it('logs no oncall.listed line on a 304', async () => {
    const etag = (await send('GET', '/oncall')).headers.get('etag') as string;
    logSpy.mockClear();

    const res = await app.request('/oncall', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(listedLines()).toEqual([]);
  });
});
