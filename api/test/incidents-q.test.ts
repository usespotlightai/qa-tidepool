import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const titles = async (path: string) => (await json<{ title: string }[]>(await send('GET', path))).map((i) => i.title).sort();
const make = (title: string, extra: Record<string, unknown> = {}) =>
  send('POST', '/incidents', { service_id: svc, title, severity: 'SEV3', ...extra });

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  await make('Checkout Timeout');
  await make('Database timeout', { severity: 'SEV1' });
  await make('Disk full');
  await make('1000 errors');
  await make('abc');
  await make('100% sure');
  await make('a_c');
});

afterEach(() => vi.restoreAllMocks());

describe('GET /incidents?q=', () => {
  it('matches a case-insensitive substring', async () => {
    expect(await titles('/incidents?q=TIMEOUT')).toEqual(['Checkout Timeout', 'Database timeout']);
  });

  it('trims the value', async () => {
    expect(await titles('/incidents?q=%20disk%20')).toEqual(['Disk full']);
  });

  it('treats % and _ literally', async () => {
    expect(await titles('/incidents?q=100%25')).toEqual(['100% sure']);
    expect(await titles('/incidents?q=a_c')).toEqual(['a_c']);
  });

  it('combines with other filters', async () => {
    expect(await titles('/incidents?q=timeout&severity=SEV1')).toEqual(['Database timeout']);
    expect(await titles(`/incidents?q=timeout&service_id=${svc}&status=triggered`)).toHaveLength(2);
    expect(await titles('/incidents?q=timeout&status=resolved')).toEqual([]);
  });

  it('counts the matches in X-Total-Count, before limit, offset and cursor', async () => {
    const res = await send('GET', '/incidents?q=timeout&limit=1');
    expect(res.headers.get('X-Total-Count')).toBe('2');
    expect(await json<unknown[]>(res)).toHaveLength(1);
    const p1 = await send('GET', '/incidents?q=timeout&paged=true&limit=1');
    expect(p1.headers.get('X-Total-Count')).toBe('2');
    const { next_cursor } = await json<{ next_cursor: string }>(p1);
    const p2 = await send('GET', `/incidents?q=timeout&paged=true&limit=1&cursor=${encodeURIComponent(next_cursor)}`);
    expect(p2.headers.get('X-Total-Count')).toBe('2');
  });

  it('rejects empty, blank, repeated and over-long q with 400 naming q', async () => {
    for (const qs of ['q=', 'q=%20%20', 'q=a&q=b', `q=${'x'.repeat(201)}`]) {
      const res = await send('GET', `/incidents?${qs}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('X-Total-Count')).toBeNull();
      expect(JSON.stringify(await res.json())).toContain('"q"');
    }
  });

  it('leaves the list unchanged without q', async () => {
    const res = await send('GET', '/incidents');
    expect(res.headers.get('X-Total-Count')).toBe('7');
  });

  it('logs only the length of q', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', '/incidents?q=timeout');
    await send('GET', '/incidents');
    const lines = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('incidents.list '));
    expect(lines[0]).toContain(' q_len=7 ');
    expect(lines[0]).not.toContain('timeout');
    expect(lines[1]).toContain(' q_len=- ');
  });

  it('keeps the filtered X-Total-Count on a 304', async () => {
    const first = await send('GET', '/incidents?q=timeout');
    const etag = first.headers.get('ETag')!;
    const res = await send('GET', '/incidents?q=timeout', undefined, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('X-Total-Count')).toBe('2');
  });
});
