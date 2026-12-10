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

const seedTeam = (team: string) => send('POST', '/services', { name: `svc-${team}`, owner_team: team });

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /oncall/:team/rotation log', () => {
  beforeEach(async () => {
    await seedTeam('platform');
  });

  it('logs rotation_saved with team and people count', async () => {
    const res = await send('POST', '/oncall/platform/rotation', {
      people: ['alice', 'bob', 'charlie'],
      rotation_start: '2026-01-05',
    });
    expect(res.status).toBe(200);

    const logCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('oncall.rotation_saved'),
    );
    expect(logCalls).toHaveLength(1);
    const logLine = JSON.parse(String(logCalls[0][0]));
    expect(logLine).toEqual({
      event: 'oncall.rotation_saved',
      team: 'platform',
      people: 3,
    });
  });

  it('logs rotation_saved with correct count on re-save', async () => {
    // First save with 3 people
    await send('POST', '/oncall/platform/rotation', {
      people: ['alice', 'bob', 'charlie'],
      rotation_start: '2026-01-05',
    });

    logSpy.mockClear();

    // Re-save with 2 people
    const res = await send('POST', '/oncall/platform/rotation', {
      people: ['alice', 'bob'],
      rotation_start: '2026-01-05',
    });
    expect(res.status).toBe(200);

    const logCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('oncall.rotation_saved'),
    );
    expect(logCalls).toHaveLength(1);
    const logLine = JSON.parse(String(logCalls[0][0]));
    expect(logLine).toEqual({
      event: 'oncall.rotation_saved',
      team: 'platform',
      people: 2,
    });
  });

  it('does not log rotation_saved for unknown team (404)', async () => {
    logSpy.mockClear();

    const res = await send('POST', '/oncall/unknown/rotation', {
      people: ['alice'],
      rotation_start: '2026-01-05',
    });
    expect(res.status).toBe(404);

    const savedLogs = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('rotation_saved'),
    );
    expect(savedLogs).toHaveLength(0);
  });

  it('does not log rotation_saved for invalid body (400)', async () => {
    logSpy.mockClear();

    const res = await send('POST', '/oncall/platform/rotation', {
      people: [],
      rotation_start: '2026-01-05',
    });
    expect(res.status).toBe(400);

    const savedLogs = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('rotation_saved'),
    );
    expect(savedLogs).toHaveLength(0);
  });
});
