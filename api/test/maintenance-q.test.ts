import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svcA: number;
let svcB: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const titles = async (path: string) => (await json<{ title: string }[]>(await send('GET', path))).map((w) => w.title).sort();
let day = 20;
const make = async (service: number, title: string) => {
  const d = day++;
  const res = await send('POST', `/services/${service}/maintenance`, {
    title,
    starts_at: `2026-06-${d}T10:00:00Z`,
    ends_at: `2026-06-${d}T11:00:00Z`,
  });
  expect(res.status).toBe(201);
};

beforeEach(async () => {
  day = 20;
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  svcA = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  svcB = (await json<{ id: number }>(await send('POST', '/services', { name: 'search', owner_team: 'platform' }))).id;
  await make(svcA, 'Database Upgrade');
  await make(svcA, 'Network upgrade');
  await make(svcB, 'Disk swap');
  await make(svcB, '100% planned');
  await make(svcB, 'a_c');
  await make(svcB, 'abc');
});

afterEach(() => vi.restoreAllMocks());

describe('GET /maintenance?q=', () => {
  it('matches a case-insensitive substring', async () => {
    expect(await titles('/maintenance?q=UPGRADE')).toEqual(['Database Upgrade', 'Network upgrade']);
  });

  it('trims the value', async () => {
    expect(await titles('/maintenance?q=%20disk%20')).toEqual(['Disk swap']);
  });

  it('treats % and _ literally', async () => {
    expect(await titles('/maintenance?q=100%25')).toEqual(['100% planned']);
    expect(await titles('/maintenance?q=a_c')).toEqual(['a_c']);
  });

  it('combines with other filters', async () => {
    expect(await titles(`/maintenance?q=upgrade&service_id=${svcB}`)).toEqual([]);
    expect(await titles(`/maintenance?q=upgrade&service_id=${svcA}`)).toHaveLength(2);
    expect(await titles('/maintenance?q=upgrade&state=active')).toEqual([]);
    expect(await titles('/maintenance?q=upgrade&state=scheduled')).toHaveLength(2);
  });

  it('counts the matches in X-Total-Count, before limit and offset', async () => {
    const res = await send('GET', '/maintenance?q=upgrade&limit=1');
    expect(res.headers.get('X-Total-Count')).toBe('2');
    expect(await json<unknown[]>(res)).toHaveLength(1);
    const off = await send('GET', '/maintenance?q=upgrade&offset=1');
    expect(off.headers.get('X-Total-Count')).toBe('2');
    expect(await json<unknown[]>(off)).toHaveLength(1);
  });

  it('leaves the count unchanged without q', async () => {
    expect((await send('GET', '/maintenance')).headers.get('X-Total-Count')).toBe('6');
  });

  it.each([['empty', ''], ['blank', '%20%20'], ['repeated', 'a&q=b'], ['too long', 'x'.repeat(121)]])('rejects %s q with a 400', async (_n, q) => {
    const res = await send('GET', `/maintenance?q=${q}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Total-Count')).toBeNull();
    expect(JSON.stringify(await res.json())).toContain('q');
  });

  it('logs q_len but not the text', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', '/maintenance?q=upgrade');
    const line = String(logSpy.mock.calls.map((c: unknown[]) => String(c[0])).find((l: string) => l.startsWith('maintenance.list ')));
    expect(line).toContain(' q_len=7 count=2 total=2 ');
    expect(line).not.toContain('upgrade');
  });
});
