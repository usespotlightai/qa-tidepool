import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

type Entry = { id: number; name: string; status: string };

let app: Hono;
let db: Db;
let a: number;
let b: number;
const now = new Date(Date.UTC(2026, 5, 1, 12));

const json = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const status = async () =>
  (await (await app.request('/public/status')).json()) as { services: Entry[] };

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
  const mk = async (name: string) =>
    ((await (await json('POST', '/services', { name, owner_team: 't' })).json()) as { id: number }).id;
  a = await mk('a');
  b = await mk('b');
});
afterEach(() => vi.restoreAllMocks());

describe('GET /public/status archived services', () => {
  it('lists only the active service', async () => {
    await json('POST', `/services/${a}/archive`);
    expect((await status()).services.map((s) => s.id)).toEqual([b]);
  });

  it('hides an archived service with an open SEV1 and an active window, leaving others alone', async () => {
    db.prepare(
      "INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, 'x', 'SEV1', 'triggered', ?)",
    ).run(a, now.toISOString());
    await json('POST', `/services/${a}/maintenance`, {
      title: 'Upgrade',
      starts_at: now.toISOString(),
      ends_at: new Date(now.getTime() + 3_600_000).toISOString(),
    });
    await json('POST', `/services/${a}/archive`);
    const { services } = await status();
    expect(services).toEqual([expect.objectContaining({ id: b, status: 'operational' })]);
  });

  it('reappears after unarchive', async () => {
    await json('POST', `/services/${a}/archive`);
    expect((await status()).services.map((s) => s.id)).toEqual([b]);
    await json('POST', `/services/${a}/unarchive`);
    expect((await status()).services.map((s) => s.id)).toEqual([a, b]);
  });

  it('returns an empty list with 200 when all are archived', async () => {
    await json('POST', `/services/${a}/archive`);
    await json('POST', `/services/${b}/archive`);
    const res = await app.request('/public/status');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { services: Entry[] }).services).toEqual([]);
  });

  it('?service_id= of an archived service returns an empty list, like an unknown id', async () => {
    await json('POST', `/services/${a}/archive`);
    const res = await app.request(`/public/status?service_id=${a}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { services: Entry[] }).services).toEqual([]);
    const active = (await (await app.request(`/public/status?service_id=${b}`)).json()) as { services: Entry[] };
    expect(active.services.map((s) => s.id)).toEqual([b]);
  });

  it('logs archived_hidden', async () => {
    await json('POST', `/services/${a}/archive`);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await status();
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('public.status'))!;
    expect(JSON.parse(line)).toMatchObject({ services: 1, archived_hidden: 1 });
  });
});
