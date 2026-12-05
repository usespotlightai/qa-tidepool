import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;
let infoSpy: ReturnType<typeof vi.spyOn>;

const get = (path: string, headers?: Record<string, string>) => app.request(path, { method: 'GET', headers });

const listLines = () =>
  infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('channels.list '));

const expectOneMsLine = () => {
  const lines = listLines();
  expect(lines).toHaveLength(1);
  const match = / ms=(\d+)$/.exec(lines[0] as string);
  expect(match).not.toBeNull();
  expect(Number.isInteger(Number(match?.[1]))).toBe(true);
};

beforeEach(async () => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z'), secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
  for (const address of ['a@example.com', 'b@example.com', 'c@example.com']) {
    const res = await app.request('/teams/platform/channels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'email', address }),
    });
    expect(res.status).toBe(201);
  }
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /teams/:team/channels ms', () => {
  it('logs one line ending in an integer ms on 200', async () => {
    expect((await get('/teams/platform/channels')).status).toBe(200);
    expectOneMsLine();
  });

  it('logs ms with limit=2', async () => {
    expect((await get('/teams/platform/channels?limit=2')).status).toBe(200);
    expectOneMsLine();
  });

  it('logs ms on a 304', async () => {
    const etag = (await get('/teams/platform/channels')).headers.get('etag') as string;
    infoSpy.mockClear();
    expect((await get('/teams/platform/channels', { 'if-none-match': etag })).status).toBe(304);
    expectOneMsLine();
  });
});
