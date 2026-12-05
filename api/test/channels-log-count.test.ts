import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;
let infoSpy: ReturnType<typeof vi.spyOn>;

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const listLines = () =>
  infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('channels.list '));

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z'), secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const seed = async () => {
  for (const address of ['a@example.com', 'b@example.com', 'c@example.com']) {
    expect((await call('POST', '/teams/platform/channels', { kind: 'email', address })).status).toBe(201);
  }
  infoSpy.mockClear();
};

describe('GET /teams/:team/channels log count', () => {
  it('logs count=0 once for an empty list', async () => {
    const res = await call('GET', '/teams/platform/channels');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    const lines = listLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ count=0( |$)/);
  });

  it('logs count=3 once for a non-empty list', async () => {
    await seed();
    const res = await call('GET', '/teams/platform/channels');
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(3);
    const lines = listLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ count=3( |$)/);
  });

  it('logs count=2 once with limit=2', async () => {
    await seed();
    const res = await call('GET', '/teams/platform/channels?limit=2');
    expect(await res.json()).toHaveLength(2);
    const lines = listLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ count=2( |$)/);
  });
});
