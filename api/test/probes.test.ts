import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const DAY = 24 * 60 * 60 * 1000;
let app: Hono;
let db: Db;
let clock: Date;

beforeEach(() => {
  clock = new Date('2026-01-10T10:00:00Z');
  db = openDb(':memory:');
  app = createApp(db, { now: () => clock });
});

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mkService = async (name = 's') =>
  ((await (await send('POST', '/services', { name, owner_team: 't' })).json()) as { id: number }).id;

const result = (service_id: number, over: Record<string, unknown> = {}) => ({
  probe: 'p1',
  service_id,
  url: 'https://example.com/health',
  ok: true,
  status_code: 200,
  latency_ms: 12,
  error: null,
  checked_at: '2026-01-10T09:59:00Z',
  ...over,
});

const post = (results: unknown[]) => send('POST', '/probes/results', { results });
const count = () => (db.prepare('SELECT COUNT(*) AS n FROM probe_results').get() as { n: number }).n;

describe('POST /probes/results', () => {
  it('stores a result with received_at from the clock', async () => {
    const id = await mkService();
    const res = await post([result(id)]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accepted: 1 });
    const list = (await (await send('GET', '/probes')).json()) as Record<string, unknown>[];
    expect(list).toEqual([
      {
        ...result(id),
        received_at: clock.toISOString(),
        last_checked_at: result(id).checked_at,
      },
    ]);
  });

  it('accepts a batch of 100', async () => {
    const id = await mkService();
    const res = await post(Array.from({ length: 100 }, (_, i) => result(id, { probe: `p${i}` })));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accepted: 100 });
    expect(count()).toBe(100);
  });

  it('rejects bad bodies with the invalid request shape', async () => {
    const id = await mkService();
    const bad: unknown[][] = [
      [],
      Array.from({ length: 101 }, () => result(id)),
      [result(id, { url: 'nope' })],
      [result(id, { checked_at: '2026-01-10T09:59:00' })],
      [result(id, { checked_at: 'yesterday' })],
      [result(id, { latency_ms: -1 })],
      [result(id, { latency_ms: 600001 })],
      [result(id, { probe: '   ' })],
      [result(id, { service_id: 0 })],
      ...[0, 99, 600, 9999, -1, 200.5].map((status_code) => [result(id, { status_code })]),
      [result(id), result(id, { status_code: 9999 })],
    ];
    for (const results of bad) {
      const res = await post(results);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: unknown[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues.length).toBeGreaterThan(0);
    }
    expect((await send('POST', '/probes/results', {})).status).toBe(400);
    expect(count()).toBe(0);
  });

  it('accepts status_code 100 and 599 at the bounds', async () => {
    const id = await mkService();
    const res = await post([result(id, { status_code: 100 }), result(id, { status_code: 599 })]);
    expect(res.status).toBe(201);
    expect(count()).toBe(2);
  });

  it('accepts latency_ms exactly 600000', async () => {
    const id = await mkService();
    const res = await post([result(id, { latency_ms: 600000 })]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accepted: 1 });
    expect(count()).toBe(1);
  });

  it('rejects latency_ms above 600000 and stores nothing', async () => {
    const id = await mkService();
    const good = result(id, { probe: 'good' });
    const bad = result(id, { probe: 'bad', latency_ms: 5_000_000_000 });
    const res = await post([good, bad]);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: (string | number)[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]?.path).toEqual(['results', 1, 'latency_ms']);
    expect(body.issues[0]?.message).toMatch(/latency_ms must be at most 600000/);
    expect(body.issues[0]?.message).toMatch(/probe bad/);
    expect(body.issues[0]?.message).toMatch(new RegExp(`service ${id}`));
    expect(count()).toBe(0);
  });

  const longUrl = (length: number) => {
    const base = 'https://a.example/';
    return base + 'x'.repeat(length - base.length);
  };

  it('accepts a url of exactly 2000 characters', async () => {
    const id = await mkService();
    const url = longUrl(2000);
    expect(url).toHaveLength(2000);
    const res = await post([result(id, { url })]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accepted: 1 });
    expect(count()).toBe(1);
  });

  it('rejects a url over 2000 characters, naming the item, and stores nothing', async () => {
    const id = await mkService();
    const res = await post([result(id, { probe: 'good' }), result(id, { probe: 'bad', url: longUrl(2001) })]);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: (string | number)[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]?.path).toEqual(['results', 1, 'url']);
    expect(body.issues[0]?.message).toBe('url must be at most 2000 characters');
    expect(count()).toBe(0);
  });

  it('rejects a url over 2000 characters with 400 even when the service is unknown', async () => {
    const id = await mkService();
    const res = await post([result(id + 5, { url: longUrl(2001) })]);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
    expect(count()).toBe(0);
  });

  it('allows ok:false with a null error', async () => {
    const id = await mkService();
    const res = await post([result(id, { ok: false, status_code: null, error: null })]);
    expect(res.status).toBe(201);
  });

  it('trims the probe name', async () => {
    const id = await mkService();
    await post([result(id, { probe: ' a ' })]);
    const list = (await (await send('GET', '/probes')).json()) as { probe: string }[];
    expect(list[0]?.probe).toBe('a');
  });

  it('404s on an unknown service and stores nothing', async () => {
    const id = await mkService();
    const res = await post([result(id), result(id + 5), result(id + 3)]);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: `service ${id + 3} not found` });
    expect(count()).toBe(0);
  });

  it('deletes rows older than 7 days on insert', async () => {
    const id = await mkService();
    await post([result(id, { probe: 'old' })]);
    clock = new Date(clock.getTime() + 7 * DAY - 1000);
    await post([result(id, { probe: 'new1' })]);
    expect(count()).toBe(2);
    clock = new Date(clock.getTime() + 2000);
    await post([result(id, { probe: 'new2' })]);
    const probes = (await (await send('GET', '/probes')).json()) as { probe: string }[];
    expect(probes.map((p) => p.probe)).toEqual(['new1', 'new2']);
  });

  it('removes results when the service is deleted', async () => {
    const id = await mkService();
    await post([result(id)]);
    await send('DELETE', `/services/${id}`);
    expect(count()).toBe(0);
  });

  it('accepts checked_at exactly now+5min', async () => {
    const id = await mkService();
    const future = new Date(clock.getTime() + 5 * 60 * 1000).toISOString();
    const res = await post([result(id, { checked_at: future })]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accepted: 1 });
    expect(count()).toBe(1);
  });

  it('rejects checked_at more than now+5min', async () => {
    const id = await mkService();
    const future = new Date(clock.getTime() + 5 * 60 * 1000 + 1).toISOString();
    const res = await post([result(id, { checked_at: future })]);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: (string | number)[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]?.path).toEqual(['results', 0, 'checked_at']);
    expect(count()).toBe(0);
  });

  it('rejects a mixed batch with one future item', async () => {
    const id = await mkService();
    const good = result(id, { probe: 'good' });
    const future = new Date(clock.getTime() + 5 * 60 * 1000 + 1).toISOString();
    const bad = result(id, { probe: 'bad', checked_at: future });
    const res = await post([good, bad]);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: (string | number)[] }[] };
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]?.path).toEqual(['results', 1, 'checked_at']);
    expect(count()).toBe(0);
  });

  it('rejects a batch with multiple future items', async () => {
    const id = await mkService();
    const good = result(id, { probe: 'good' });
    const future = new Date(clock.getTime() + 5 * 60 * 1000 + 1).toISOString();
    const bad1 = result(id, { probe: 'bad1', checked_at: future });
    const bad2 = result(id, { probe: 'bad2', checked_at: future });
    const res = await post([good, bad1, bad2]);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: (string | number)[] }[] };
    expect(body.issues).toHaveLength(2);
    expect(body.issues[0]?.path).toEqual(['results', 1, 'checked_at']);
    expect(body.issues[1]?.path).toEqual(['results', 2, 'checked_at']);
    expect(count()).toBe(0);
  });

  it('accepts past-dated results', async () => {
    const id = await mkService();
    const past = new Date(clock.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const res = await post([result(id, { checked_at: past })]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accepted: 1 });
    expect(count()).toBe(1);
  });

  it('gives 400 for future checked_at before 404 for unknown service', async () => {
    const id = await mkService();
    const future = new Date(clock.getTime() + 5 * 60 * 1000 + 1).toISOString();
    const res = await post([result(id + 5, { checked_at: future })]);
    expect(res.status).toBe(400);
    expect(count()).toBe(0);
  });
});

describe('GET /probes', () => {
  it('is empty at first', async () => {
    const res = await send('GET', '/probes');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('returns the latest by checked_at, ordered by service then probe', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([
      result(b, { probe: 'x' }),
      result(a, { probe: 'z' }),
      result(a, { probe: 'y', latency_ms: 1, checked_at: '2026-01-10T09:00:00Z' }),
    ]);
    await post([
      result(a, { probe: 'y', latency_ms: 2, checked_at: '2026-01-10T09:30:00Z', ok: false }),
      result(a, { probe: 'y', latency_ms: 3, checked_at: '2026-01-10T08:00:00Z' }),
    ]);
    const list = (await (await send('GET', '/probes')).json()) as {
      probe: string;
      service_id: number;
      latency_ms: number;
      ok: boolean;
      checked_at: string;
      last_checked_at: string | null;
    }[];
    expect(list.map((r) => [r.service_id, r.probe])).toEqual([
      [a, 'y'],
      [a, 'z'],
      [b, 'x'],
    ]);
    expect(list[0]).toMatchObject({ latency_ms: 2, ok: false });
    for (const r of list) expect(r.last_checked_at).toBe(r.checked_at);
    expect(list[0]?.last_checked_at).toBe('2026-01-10T09:30:00Z');
  });

  describe('?service_id=', () => {
    const list = async (qs: string) => (await send('GET', `/probes${qs}`)).json() as Promise<{ service_id: number; probe: string; latency_ms: number }[]>;

    it('returns only that service, latest per probe, ordered by probe', async () => {
      const a = await mkService('a');
      const b = await mkService('b');
      await post([
        result(b, { probe: 'x' }),
        result(a, { probe: 'z' }),
        result(a, { probe: 'y', latency_ms: 1, checked_at: '2026-01-10T09:00:00Z' }),
        result(a, { probe: 'y', latency_ms: 2, checked_at: '2026-01-10T09:30:00Z' }),
      ]);
      const rows = await list(`?service_id=${a}`);
      expect(rows.map((r) => [r.service_id, r.probe])).toEqual([[a, 'y'], [a, 'z']]);
      expect(rows[0]?.latency_ms).toBe(2);
      expect(await list('')).toHaveLength(3);
    });

    it('returns [] for a service without probes or an unknown service', async () => {
      const a = await mkService('a');
      const res = await send('GET', `/probes?service_id=${a}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
      expect(await list('?service_id=9999')).toEqual([]);
    });

    it.each(['abc', '0', '-1', '1.5', '', '1&service_id=2'])('400 for service_id=%s', async (v) => {
      expect((await send('GET', `/probes?service_id=${v}`)).status).toBe(400);
    });

    it('ignores unknown params', async () => {
      expect((await send('GET', '/probes?foo=1')).status).toBe(200);
    });

    it('leaves the public status route unfiltered', async () => {
      const a = await mkService('a');
      const b = await mkService('b');
      await post([result(a), result(b)]);
      expect(await list('')).toHaveLength(2);
      expect((await send('GET', '/public/status')).status).toBe(200);
    });
  });
});

describe('GET /probes Cache-Control', () => {
  it('is no-store on a 200', async () => {
    const res = await send('GET', '/probes');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a filtered 200', async () => {
    const res = await send('GET', '/probes?service_id=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each(['service_id=abc', 'service_id=1&service_id=2'])('is no-store on the 400 for %s', async (q) => {
    const res = await send('GET', `/probes?${q}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is not sent on POST /probes/results', async () => {
    const id = await mkService();
    const res = await post([result(id)]);
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBeNull();
  });
});

describe('GET /probes nosniff', () => {
  it('is sent on a 200', async () => {
    const res = await send('GET', '/probes');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('is sent on a filtered 200', async () => {
    const res = await send('GET', '/probes?service_id=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each(['service_id=abc', 'service_id=1&service_id=2'])('is sent on the 400 for %s', async (q) => {
    const res = await send('GET', `/probes?${q}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('is not sent on POST /probes/results', async () => {
    const id = await mkService();
    const res = await post([result(id)]);
    expect(res.status).toBe(201);
    expect(res.headers.get('x-content-type-options')).toBeNull();
  });
});

describe('GET /probes X-Total-Count', () => {
  it('is 0 on an empty db', async () => {
    const res = await send('GET', '/probes');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('counts the latest rows only, matching the body length', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([
      result(a, { probe: 'y', checked_at: '2026-01-10T09:00:00Z' }),
      result(a, { probe: 'y', checked_at: '2026-01-10T09:30:00Z' }),
      result(a, { probe: 'z' }),
      result(b, { probe: 'x' }),
    ]);
    const res = await send('GET', '/probes');
    expect(res.status).toBe(200);
    const list = (await res.json()) as unknown[];
    expect(list).toHaveLength(3);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('counts only the filtered service', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([result(a, { probe: 'y' }), result(a, { probe: 'z' }), result(b, { probe: 'x' })]);
    const res = await send('GET', `/probes?service_id=${a}`);
    expect(res.status).toBe(200);
    expect((await res.json()) as unknown[]).toHaveLength(2);
    expect(res.headers.get('x-total-count')).toBe('2');
    const unknown = await send('GET', '/probes?service_id=999');
    expect(unknown.headers.get('x-total-count')).toBe('0');
  });

  it.each(['service_id=abc', 'service_id=1&service_id=2', 'ok=yes', 'ok=', 'ok=1', 'ok=TRUE', 'ok=true&ok=false'])('is not sent on the 400 for %s', async (q) => {
    const res = await send('GET', `/probes?${q}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });

  it('is not sent on POST /probes/results', async () => {
    const id = await mkService();
    const res = await post([result(id)]);
    expect(res.status).toBe(201);
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});

describe('GET /probes?ok=', () => {
  const list = async (q: string) => {
    const res = await send('GET', `/probes${q}`);
    return { res, body: (await res.json()) as { probe: string; service_id: number; ok: boolean }[] };
  };

  it('filters on the latest result, not any result', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([
      result(a, { probe: 'recovered', ok: false, status_code: 500, checked_at: '2026-01-10T09:50:00Z' }),
      result(a, { probe: 'recovered', ok: true, checked_at: '2026-01-10T09:55:00Z' }),
      result(a, { probe: 'failing', ok: false, status_code: 500 }),
      result(b, { probe: 'failing', ok: false, status_code: 500 }),
      result(b, { probe: 'fine' }),
    ]);
    const bad = await list('?ok=false');
    expect(bad.body.map((r) => `${r.service_id}/${r.probe}`)).toEqual([`${a}/failing`, `${b}/failing`]);
    expect(bad.res.headers.get('x-total-count')).toBe('2');
    const good = await list('?ok=true');
    expect(good.body.map((r) => `${r.service_id}/${r.probe}`)).toEqual([`${a}/recovered`, `${b}/fine`]);
    expect(good.res.headers.get('x-total-count')).toBe('2');
    expect((await list('')).body).toHaveLength(4);
  });

  it('combines with service_id and returns [] with count 0 on no match', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([result(a, { ok: false, status_code: 500 }), result(b, { ok: false, status_code: 500 })]);
    const one = await list(`?ok=false&service_id=${b}`);
    expect(one.body.map((r) => r.service_id)).toEqual([b]);
    const none = await list(`?ok=true&service_id=${b}`);
    expect(none.body).toEqual([]);
    expect(none.res.headers.get('x-total-count')).toBe('0');
  });

  it.each(['ok=yes', 'ok=', 'ok=1', 'ok=TRUE', 'ok=true&ok=false'])('is a 400 for %s', async (q) => {
    const res = await send('GET', `/probes?${q}`);
    expect(res.status).toBe(400);
  });
});

describe('GET /probes?probe=', () => {
  const list = async (q: string) => {
    const res = await send('GET', `/probes${q}`);
    return { res, body: (await res.json()) as { probe: string; service_id: number; ok: boolean; latency_ms: number }[] };
  };

  it('keeps only the latest result per service of that exact probe', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([
      result(a, { probe: 'http', latency_ms: 1, checked_at: '2026-01-10T09:00:00Z' }),
      result(a, { probe: 'http', latency_ms: 2, checked_at: '2026-01-10T09:30:00Z' }),
      result(b, { probe: 'http' }),
      result(a, { probe: 'dns' }),
    ]);
    const { res, body } = await list('?probe=http');
    expect(body.map((r) => `${r.service_id}/${r.probe}/${r.latency_ms}`)).toEqual([`${a}/http/2`, `${b}/http/12`]);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('returns [] with count 0 for an unknown name or a different case', async () => {
    const a = await mkService('a');
    await post([result(a, { probe: 'http' })]);
    for (const q of ['?probe=nope', '?probe=HTTP', '?probe=http%20']) {
      const { res, body } = await list(q);
      expect(res.status).toBe(200);
      expect(body).toEqual([]);
      expect(res.headers.get('x-total-count')).toBe('0');
    }
  });

  it('combines with service_id and ok on the latest result', async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([
      result(a, { probe: 'http', ok: false, status_code: 500, checked_at: '2026-01-10T09:00:00Z' }),
      result(a, { probe: 'http', ok: true, checked_at: '2026-01-10T09:30:00Z' }),
      result(b, { probe: 'http', ok: false, status_code: 500 }),
      result(b, { probe: 'dns', ok: false, status_code: 500 }),
    ]);
    expect((await list(`?probe=http&service_id=${a}`)).body.map((r) => r.service_id)).toEqual([a]);
    expect((await list('?probe=http&ok=false')).body.map((r) => r.service_id)).toEqual([b]);
    expect((await list(`?probe=http&ok=false&service_id=${a}`)).body).toEqual([]);
  });

  it.each(['probe=', 'probe=a&probe=b'])('is a 400 for %s, still no-store and nosniff', async (q) => {
    const res = await send('GET', `/probes?${q}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends no-store and nosniff on the filtered 200', async () => {
    const res = await send('GET', '/probes?probe=x');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('GET /probes?since=', () => {
  const seed = async () => {
    const a = await mkService('a');
    const b = await mkService('b');
    await post([
      result(a, { probe: 'A', checked_at: '2026-01-10T08:00:00Z' }),
      result(a, { probe: 'A', checked_at: '2026-01-10T09:00:00.000Z' }),
      result(b, { probe: 'B', checked_at: '2026-01-10T07:00:00Z', ok: false }),
    ]);
    return { a, b };
  };
  const get = (qs: string) => send('GET', `/probes?${qs}`);

  it('returns everything when omitted', async () => {
    await seed();
    expect((await (await get('')).json() as unknown[]).length).toBe(2);
  });

  it('is inclusive and compares instants across formats', async () => {
    await seed();
    const eq = await get('since=2026-01-10T09:00:00Z');
    expect(eq.headers.get('X-Total-Count')).toBe('1');
    const later = await get('since=2026-01-10T09:00:00.001Z');
    expect(later.status).toBe(200);
    expect(await later.json()).toEqual([]);
    expect(later.headers.get('X-Total-Count')).toBe('0');
  });

  it('drops stale probes and does not resurrect older rows', async () => {
    await seed();
    const res = await get('since=2026-01-10T07:30:00Z');
    const body = (await res.json()) as { probe: string; checked_at: string }[];
    expect(body.map((r) => [r.probe, r.checked_at])).toEqual([['A', '2026-01-10T09:00:00.000Z']]);
    expect(res.headers.get('X-Total-Count')).toBe('1');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('treats an offset form as the same instant', async () => {
    await seed();
    const res = await get('since=2026-01-10T11:00:00%2B02:00');
    expect(res.headers.get('X-Total-Count')).toBe('1');
  });

  it('combines with ok, service_id and probe', async () => {
    const { a } = await seed();
    expect((await (await get('since=2026-01-10T00:00:00Z&ok=false')).json() as unknown[]).length).toBe(1);
    expect((await get(`since=2026-01-10T00:00:00Z&service_id=${a}`)).headers.get('X-Total-Count')).toBe('1');
    expect((await get('since=2026-01-10T00:00:00Z&probe=B')).headers.get('X-Total-Count')).toBe('1');
    expect((await get('since=2026-01-10T08:00:00Z&probe=B')).headers.get('X-Total-Count')).toBe('0');
  });

  it('leaves the public status route unfiltered', async () => {
    await seed();
    expect((await send('GET', '/public/status?since=2026-01-11T00:00:00Z')).status).not.toBe(400);
  });

  it.each(['since=yesterday', 'since=2026-01-10', 'since=', 'since=2026-13-40T00:00:00Z', 'since=2026-01-10T00:00:00Z&since=2026-01-10T01:00:00Z'])(
    'rejects %s with 400 naming since',
    async (qs) => {
      const res = await get(qs);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('since');
      expect(res.headers.get('X-Total-Count')).toBeNull();
    },
  );
});
