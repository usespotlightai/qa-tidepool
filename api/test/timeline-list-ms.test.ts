import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let infoSpy: ReturnType<typeof vi.spyOn>;
let id: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const listLines = () =>
  infoSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('incident.timeline_list '));

const expectOneMsLine = (): number => {
  const lines = listLines();
  expect(lines).toHaveLength(1);
  const match = / ms=(\d+)$/.exec(lines[0] as string);
  expect(match).not.toBeNull();
  const ms = Number(match?.[1]);
  expect(Number.isInteger(ms)).toBe(true);
  expect(ms).toBeGreaterThanOrEqual(0);
  return ms;
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = ((await (await send('POST', '/services', { name: 'checkout', owner_team: 'platform' })).json()) as { id: number }).id;
  id = ((await (await send('POST', '/incidents', { service_id: svc, title: 'incident', severity: 'SEV1' })).json()) as { id: number }).id;
  for (let i = 0; i < 2; i++) await send('POST', `/incidents/${id}/timeline`, { body: `note ${i}` });
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /incidents/:id/timeline ms', () => {
  it('logs one line ending in an integer ms on 200', async () => {
    expect((await send('GET', `/incidents/${id}/timeline`)).status).toBe(200);
    expectOneMsLine();
  });

  it('logs ms with limit=1', async () => {
    expect((await send('GET', `/incidents/${id}/timeline?limit=1`)).status).toBe(200);
    expectOneMsLine();
  });

  it('rounds the elapsed time to whole milliseconds', async () => {
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 42.75));
    expect((await send('GET', `/incidents/${id}/timeline`)).status).toBe(200);
    expect(expectOneMsLine()).toBe(43);
  });
});
