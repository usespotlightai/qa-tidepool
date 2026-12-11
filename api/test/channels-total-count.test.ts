import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;
let infoSpy: ReturnType<typeof vi.spyOn>;
let clock = new Date('2026-06-01T12:00:00.000Z');

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const total = async (q = '', team = 'platform') =>
  (await call('GET', `/teams/${team}/channels${q}`)).headers.get('x-total-count');

beforeEach(async () => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => clock, secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('web', 'other');
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  clock = new Date('2026-05-01T12:00:00.000Z');
  await call('POST', '/teams/platform/channels', { kind: 'email', address: 'a@example.com' });
  await call('POST', '/teams/platform/channels', { kind: 'email', address: 'b@example.com' });
  clock = new Date('2026-06-01T12:00:00.000Z');
  await call('POST', '/teams/platform/channels', { kind: 'slack', webhook_url: 'https://hooks.slack.com/services/T/B/x' });
  await call('POST', '/teams/other/channels', { kind: 'email', address: 'z@example.com' });
  infoSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /teams/:team/channels X-Total-Count', () => {
  it('equals the total with no params, ignoring other teams', async () => {
    expect(await total()).toBe('3');
  });

  it('ignores limit and offset', async () => {
    expect(await total('?limit=1')).toBe('3');
    expect(await total('?offset=1')).toBe('3');
    expect(await total('?limit=1&offset=1')).toBe('3');
  });

  it('counts the filtered set under kind and since', async () => {
    expect(await total('?kind=email')).toBe('2');
    expect(await total('?since=2026-05-15T00:00:00Z')).toBe('1');
    expect(await total('?kind=email&since=2026-05-15T00:00:00Z')).toBe('0');
  });

  it('keeps the full total when offset is past the end', async () => {
    const res = await call('GET', '/teams/platform/channels?offset=50');
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is 0 when nothing matches for a known team', async () => {
    expect(await total('?since=2030-01-01T00:00:00Z')).toBe('0');
  });

  it('is sent on a 304', async () => {
    const etag = (await call('GET', '/teams/platform/channels')).headers.get('etag') as string;
    const res = await call('GET', '/teams/platform/channels', undefined, { 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is absent on a 400', async () => {
    const res = await call('GET', '/teams/platform/channels?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });

  it('is logged as total=', async () => {
    await call('GET', '/teams/platform/channels?limit=1');
    const lines = infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('channels.list '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ count=1 total=3 /);
  });
});
