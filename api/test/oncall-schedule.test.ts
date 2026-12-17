import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let now: Date;
let app: Hono;

const json = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const setRotation = (rotation_start: string) =>
  json('POST', '/oncall/t/rotation', { people: ['ann', 'bob', 'charlie'], rotation_start });

beforeEach(async () => {
  now = new Date('2026-01-13T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => now });
  await json('POST', '/services', { name: 'a', owner_team: 't' });
  await setRotation('2026-01-05');
});

describe('GET /oncall/:team/schedule', () => {
  it('returns default 4 handovers', async () => {
    const res = await app.request('/oncall/t/schedule');
    expect(res.status).toBe(200);
    const body = await res.json() as unknown[];
    expect(body).toHaveLength(4);
    expect(body[0]).toEqual({
      person: 'charlie',
      starts_at: '2026-01-19T00:00:00.000Z',
      ends_at: '2026-01-26T00:00:00.000Z',
    });
    expect(body[1]).toEqual({
      person: 'ann',
      starts_at: '2026-01-26T00:00:00.000Z',
      ends_at: '2026-02-02T00:00:00.000Z',
    });
    expect(body[2]).toEqual({
      person: 'bob',
      starts_at: '2026-02-02T00:00:00.000Z',
      ends_at: '2026-02-09T00:00:00.000Z',
    });
    expect(body[3]).toEqual({
      person: 'charlie',
      starts_at: '2026-02-09T00:00:00.000Z',
      ends_at: '2026-02-16T00:00:00.000Z',
    });
  });

  it('wraps to first person after last', async () => {
    const res = await app.request('/oncall/t/schedule?count=5');
    const body = await res.json() as unknown[];
    expect(body).toHaveLength(5);
    expect(body[4]).toEqual({
      person: 'ann',
      starts_at: '2026-02-16T00:00:00.000Z',
      ends_at: '2026-02-23T00:00:00.000Z',
    });
  });

  it('respects count=1', async () => {
    const res = await app.request('/oncall/t/schedule?count=1');
    const body = await res.json() as Array<{ person: string }>;
    expect(body).toHaveLength(1);
    expect(body[0]?.person).toBe('charlie');
  });

  it('respects count=12', async () => {
    const res = await app.request('/oncall/t/schedule?count=12');
    const body = await res.json() as unknown[];
    expect(body).toHaveLength(12);
  });

  it('chains handovers correctly', async () => {
    const res = await app.request('/oncall/t/schedule?count=4');
    const body = await res.json() as Array<{ starts_at: string; ends_at: string }>;
    for (let i = 0; i < body.length - 1; i++) {
      expect(body[i + 1]?.starts_at).toBe(body[i]?.ends_at);
    }
  });

  it('rejects count=0 with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=0');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid request', issues: expect.any(Array) });
  });

  it('rejects count=13 with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=13');
    expect(res.status).toBe(400);
  });

  it('rejects count=abc with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=abc');
    expect(res.status).toBe(400);
  });

  it('rejects count=1.5 with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=1.5');
    expect(res.status).toBe(400);
  });

  it('rejects count=-1 with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=-1');
    expect(res.status).toBe(400);
  });

  it('rejects empty count with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=');
    expect(res.status).toBe(400);
  });

  it('rejects repeated count with 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=1&count=2');
    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown team', async () => {
    const res = await app.request('/oncall/unknown/schedule');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no rotation for team: unknown' });
  });

  it('sets Cache-Control and nosniff on 200', async () => {
    const res = await app.request('/oncall/t/schedule');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets Cache-Control and nosniff on 400', async () => {
    const res = await app.request('/oncall/t/schedule?count=abc');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets Cache-Control and nosniff on 404', async () => {
    const res = await app.request('/oncall/unknown/schedule');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('single-person rotation', async () => {
    await json('POST', '/services', { name: 'solo-service', owner_team: 'solo' });
    await json('POST', '/oncall/solo/rotation', { people: ['alice'], rotation_start: '2026-01-05' });
    const res = await app.request('/oncall/solo/schedule?count=3');
    const body = await res.json() as Array<{ person: string }>;
    expect(body).toHaveLength(3);
    expect(body.map((h) => h.person)).toEqual(['alice', 'alice', 'alice']);
  });

  it('year-end crossing', async () => {
    // Test that timestamps can cross year boundaries
    now = new Date('2025-12-31T12:00:00Z');
    app = createApp(openDb(':memory:'), { now: () => now });
    await json('POST', '/services', { name: 'a', owner_team: 'y' });
    await json('POST', '/oncall/y/rotation', { people: ['alice', 'bob'], rotation_start: '2025-12-20' });

    const res = await app.request('/oncall/y/schedule?count=3');
    expect(res.status).toBe(200);
    const body = await res.json() as Array<{ person: string; starts_at: string }>;
    expect(body).toHaveLength(3);
    expect(body.some((h) => h.starts_at.includes('2026'))).toBe(true);
  });

  it('not-started rotation returns 200 with schedule beginning at rotation_start', async () => {
    // Set now to before rotation_start
    now = new Date('2025-01-01T12:00:00Z');
    app = createApp(openDb(':memory:'), { now: () => now });
    await json('POST', '/services', { name: 'a', owner_team: 'future' });
    await json('POST', '/oncall/future/rotation', { people: ['alice', 'bob'], rotation_start: '2025-02-01' });

    const res = await app.request('/oncall/future/schedule?count=2');
    expect(res.status).toBe(200);
    const body = await res.json() as unknown[];
    expect(body).toHaveLength(2);
    expect(body[0]).toEqual({
      person: 'alice',
      starts_at: '2025-02-01T00:00:00.000Z',
      ends_at: '2025-02-08T00:00:00.000Z',
    });
  });

  describe('?from=', () => {
    const get = (q: string) => app.request(`/oncall/t/schedule?${q}`);
    type H = { person: string; starts_at: string; ends_at: string };

    it('lists handovers after the from date with chained timestamps', async () => {
      const res = await get('from=2026-03-02');
      expect(res.status).toBe(200);
      const body = (await res.json()) as H[];
      expect(body).toHaveLength(4);
      expect(body[0]).toEqual({ person: 'ann', starts_at: '2026-03-09T00:00:00.000Z', ends_at: '2026-03-16T00:00:00.000Z' });
      expect(body[1]).toEqual({ person: 'bob', starts_at: '2026-03-16T00:00:00.000Z', ends_at: '2026-03-23T00:00:00.000Z' });
      expect(body.map((h) => h.person)).not.toEqual(((await (await get('count=4')).json()) as H[]).map((h) => h.person));
    });

    it('mid-week from starts at the next handover', async () => {
      const body = (await (await get('from=2026-03-04&count=1')).json()) as H[];
      expect(body[0]?.starts_at).toBe('2026-03-09T00:00:00.000Z');
    });

    it('from on a handover day skips that day\'s shift', async () => {
      const body = (await (await get('from=2026-03-09&count=1')).json()) as H[];
      expect(body[0]?.starts_at).toBe('2026-03-16T00:00:00.000Z');
    });

    it('past from and from before rotation_start are allowed', async () => {
      const past = await get('from=2026-01-08&count=1');
      expect(past.status).toBe(200);
      expect(((await past.json()) as H[])[0]?.starts_at).toBe('2026-01-12T00:00:00.000Z');
      const before = await get('from=2025-06-01&count=2');
      expect(before.status).toBe(200);
      const body = (await before.json()) as H[];
      expect(body).toHaveLength(2);
      expect(body[0]).toEqual({ person: 'ann', starts_at: '2026-01-05T00:00:00.000Z', ends_at: '2026-01-12T00:00:00.000Z' });
    });

    it('count applies after from', async () => {
      expect(((await (await get('from=2026-03-02&count=2')).json()) as H[])).toHaveLength(2);
    });

    it.each(['2026-02-30', '2026-13-01', '26-01-01', 'abc', '', '2026-1-5'])('rejects from=%s', async (v) => {
      const res = await get(`from=${v}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const body = (await res.json()) as { error: string; issues: unknown[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues.length).toBeGreaterThan(0);
    });

    it('rejects a repeated from', async () => {
      const res = await get('from=2026-03-02&from=2026-03-09');
      expect(res.status).toBe(400);
    });

    it('unknown team is still 404 with a valid from', async () => {
      expect((await app.request('/oncall/nope/schedule?from=2026-03-02')).status).toBe(404);
    });
  });
});
