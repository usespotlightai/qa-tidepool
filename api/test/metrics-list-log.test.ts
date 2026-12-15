import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const NOW = new Date('2026-06-15T00:00:00.000Z');

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;

const lines = (prefix: string) =>
  logSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith(prefix));

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'team');
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('web', 'team');
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /metrics metrics.listed log', () => {
  it('logs one line with the default window and all services', async () => {
    expect((await app.request('/metrics')).status).toBe(200);
    const l = lines('metrics.listed ');
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(/^metrics\.listed from=\S+ to=\S+ service_id=- days=- services=2 ms=\d+$/);
    expect(l[0]).toContain('from=2026-05-16T00:00:00.000Z to=2026-06-15T00:00:00.000Z');
  });

  it('logs the service_id and the normalised explicit window', async () => {
    const res = await app.request('/metrics?service_id=1&from=2026-06-01T02:00:00%2B02:00&to=2026-06-10T00:00:00Z');
    expect(res.status).toBe(200);
    const l = lines('metrics.listed ');
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(
      /^metrics\.listed from=2026-06-01T00:00:00\.000Z to=2026-06-10T00:00:00\.000Z service_id=1 days=- services=1 ms=\d+$/,
    );
  });

  it('logs no metrics.listed line on a 404', async () => {
    expect((await app.request('/metrics?service_id=99')).status).toBe(404);
    expect(lines('metrics.listed ')).toHaveLength(0);
    expect(lines('{"event":"metrics.service_not_found"')).toHaveLength(1);
  });

  it('logs no metrics.listed line on a 400', async () => {
    expect((await app.request('/metrics?from=2026-06-10T00:00:00Z&to=2026-06-01T00:00:00Z')).status).toBe(400);
    expect(lines('metrics.listed ')).toHaveLength(0);
  });

  it('logs the days parameter when provided', async () => {
    const res = await app.request('/metrics?days=7');
    expect(res.status).toBe(200);
    const l = lines('metrics.listed ');
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(/^metrics\.listed from=\S+ to=\S+ service_id=- days=7 services=2 ms=\d+$/);
  });

  it('logs no metrics.listed line on a 400 for invalid days', async () => {
    expect((await app.request('/metrics?days=0')).status).toBe(400);
    expect(lines('metrics.listed ')).toHaveLength(0);
  });

  it('logs no metrics.listed line on a 400 for days with from', async () => {
    expect((await app.request('/metrics?days=7&from=2026-06-01T00:00:00Z')).status).toBe(400);
    expect(lines('metrics.listed ')).toHaveLength(0);
  });
});
