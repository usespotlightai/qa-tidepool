import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let infoSpy: ReturnType<typeof vi.spyOn>;

const get = (path: string) => app.request(path, { method: 'GET' });

const listLines = () =>
  infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('slo.list '));

const expectOneMsLine = () => {
  const lines = listLines();
  expect(lines).toHaveLength(1);
  const match = / ms=(\d+)$/.exec(lines[0] as string);
  expect(match).not.toBeNull();
  expect(Number.isInteger(Number(match?.[1]))).toBe(true);
};

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z') });
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /slo logs the request duration', () => {
  it('logs one line ending in a whole-number ms for an empty list', async () => {
    expect((await get('/slo')).status).toBe(200);
    expectOneMsLine();
  });

  it('logs one line ending in ms with services and limit=1', async () => {
    const db = openDb(':memory:');
    app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z') });
    for (const name of ['a', 'b']) db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'platform');
    expect((await get('/slo')).status).toBe(200);
    expectOneMsLine();
    infoSpy.mockClear();
    expect((await get('/slo?limit=1')).status).toBe(200);
    expectOneMsLine();
  });
});
