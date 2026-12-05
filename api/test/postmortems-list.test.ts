import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let clock: Date;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = async (qs = '') => json<{ id: number; state: string; timeline: unknown[] }[]>(await send('GET', `/postmortems${qs}`));
const ids = async (qs = '') => (await list(qs)).map((p) => p.id);

const service = async (name: string) =>
  (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: 'platform' }))).id;
const postmortem = async (svc: number) => {
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  return (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
};
const fill = (id: number) => send('PATCH', `/postmortems/${id}`, { summary: 's', impact: 'i', root_cause: 'r' });

let svcA: number;
let svcB: number;

beforeEach(async () => {
  db = openDb(':memory:');
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(db, { now: () => clock });
  svcA = await service('checkout');
  svcB = await service('search');
});

describe('GET /postmortems X-Total-Count', () => {
  it('is "0" on an empty list', async () => {
    const res = await send('GET', '/postmortems');
    expect(res.headers.get('x-total-count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('matches the body length when not empty', async () => {
    for (let i = 0; i < 3; i++) await postmortem(svcA);
    const res = await send('GET', '/postmortems');
    expect(res.headers.get('x-total-count')).toBe('3');
    expect((await json<unknown[]>(res)).length).toBe(3);
  });

  it('counts before limit', async () => {
    for (let i = 0; i < 3; i++) await postmortem(svcA);
    const res = await send('GET', '/postmortems?limit=2');
    expect(res.headers.get('x-total-count')).toBe('3');
    expect((await json<unknown[]>(res)).length).toBe(2);
  });

  it('counts the filtered set, with and without limit', async () => {
    await postmortem(svcA);
    await postmortem(svcA);
    await postmortem(svcB);
    const a = await send('GET', `/postmortems?service_id=${svcA}`);
    expect(a.headers.get('x-total-count')).toBe('2');
    const b = await send('GET', `/postmortems?service_id=${svcA}&limit=1`);
    expect(b.headers.get('x-total-count')).toBe('2');
    const c = await send('GET', '/postmortems?state=published&limit=1');
    expect(c.headers.get('x-total-count')).toBe('0');
  });

  it('is on the 304', async () => {
    await postmortem(svcA);
    await postmortem(svcA);
    const first = await send('GET', '/postmortems?limit=1');
    const res = await app.request('/postmortems?limit=1', { headers: { 'if-none-match': first.headers.get('etag') ?? '' } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('is absent on 400', async () => {
    const res = await send('GET', '/postmortems?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});

describe('GET /postmortems', () => {
  it('returns [] when there are none', async () => {
    expect(await list()).toEqual([]);
  });

  it('lists newest first, ties broken by id desc', async () => {
    const a = await postmortem(svcA);
    const b = await postmortem(svcA);
    clock = new Date('2026-06-15T13:00:00Z');
    const c = await postmortem(svcB);
    expect(await ids()).toEqual([c, b, a]);
  });

  it('orders by created_at before id', async () => {
    const a = await postmortem(svcA);
    const b = await postmortem(svcA);
    db.prepare('UPDATE postmortems SET created_at = ? WHERE id = ?').run('2026-07-01T00:00:00.000Z', a);
    expect(await ids()).toEqual([a, b]);
  });

  it('filters by each state', async () => {
    const d = await postmortem(svcA);
    const r = await postmortem(svcA);
    const p = await postmortem(svcA);
    for (const id of [r, p]) {
      await fill(id);
      await send('POST', `/postmortems/${id}/submit`);
    }
    await send('POST', `/postmortems/${p}/publish`);
    expect(await ids('?state=draft')).toEqual([d]);
    expect(await ids('?state=in_review')).toEqual([r]);
    expect(await ids('?state=published')).toEqual([p]);
  });

  it('filters by service_id; unknown service gives []', async () => {
    const a = await postmortem(svcA);
    const b = await postmortem(svcB);
    expect(await ids(`?service_id=${svcA}`)).toEqual([a]);
    expect(await ids(`?service_id=${svcB}`)).toEqual([b]);
    const res = await send('GET', '/postmortems?service_id=999');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('combines filters with AND', async () => {
    const a = await postmortem(svcA);
    await postmortem(svcB);
    await fill(a);
    await send('POST', `/postmortems/${a}/submit`);
    expect(await ids(`?state=in_review&service_id=${svcA}`)).toEqual([a]);
    expect(await ids(`?state=in_review&service_id=${svcB}`)).toEqual([]);
    expect(await ids(`?state=draft&service_id=${svcA}`)).toEqual([]);
  });

  it('filters by incident_id and combines with other filters', async () => {
    const a = await postmortem(svcA);
    const b = await postmortem(svcB);
    const incOf = async (id: number) => (await json<{ incident_id: number }>(await send('GET', `/postmortems/${id}`))).incident_id;
    const ia = await incOf(a);
    expect(await ids(`?incident_id=${ia}`)).toEqual([a]);
    expect(await ids(`?incident_id=${await incOf(b)}`)).toEqual([b]);
    expect(await ids(`?incident_id=${ia}&service_id=${svcA}&state=draft`)).toEqual([a]);
    expect(await ids(`?incident_id=${ia}&service_id=${svcB}`)).toEqual([]);
    expect(await ids(`?incident_id=${ia}&state=published`)).toEqual([]);
  });

  it('gives [] for an unknown incident or one without a postmortem', async () => {
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svcA, title: 'y', severity: 'SEV1' }))).id;
    for (const id of [999, inc]) {
      const res = await send('GET', `/postmortems?incident_id=${id}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    }
  });

  it('returns 400 on invalid values', async () => {
    for (const qs of ['state=bogus', 'service_id=abc', 'service_id=0', 'incident_id=abc', 'incident_id=0', 'incident_id=-1', 'incident_id=1.5', 'incident_id=']) {
      expect((await send('GET', `/postmortems?${qs}`)).status).toBe(400);
    }
  });

  it('includes parsed timeline and no action_items', async () => {
    await postmortem(svcA);
    const [item] = await json<Record<string, unknown>[]>(await send('GET', '/postmortems'));
    expect(Array.isArray(item?.timeline)).toBe(true);
    expect(item).not.toHaveProperty('action_items');
  });

  it('does not shadow GET /postmortems/:id', async () => {
    const a = await postmortem(svcA);
    const res = await send('GET', `/postmortems/${a}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: a, action_items: [] });
  });

  it('sends Cache-Control: no-store on 200 and on a 400', async () => {
    const ok = await send('GET', '/postmortems');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const bad = await send('GET', '/postmortems?state=bogus');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');
  });

  it('sends X-Content-Type-Options: nosniff on 200 and on 400', async () => {
    const ok = await send('GET', '/postmortems');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    const bad = await send('GET', '/postmortems?state=bogus');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends Cross-Origin-Resource-Policy: same-origin on 200, 304 and 400', async () => {
    const ok = await send('GET', '/postmortems');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const etag = ok.headers.get('etag') as string;
    const res304 = await app.request('/postmortems', { headers: { 'if-none-match': etag } });
    expect(res304.status).toBe(304);
    expect(res304.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const bad = await send('GET', '/postmortems?bogus=1');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends X-Frame-Options: DENY on 200, 304 and 400', async () => {
    const ok = await send('GET', '/postmortems');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-frame-options')).toBe('DENY');
    const etag = ok.headers.get('etag') as string;
    const res304 = await app.request('/postmortems', { headers: { 'if-none-match': etag } });
    expect(res304.status).toBe(304);
    expect(res304.headers.get('x-frame-options')).toBe('DENY');
    const bad = await send('GET', '/postmortems?bogus=1');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('x-frame-options')).toBe('DENY');
  });
});

describe('GET /postmortems Cache-Control', () => {
  it('is no-store on 200', async () => {
    const res = await send('GET', '/postmortems');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on 400', async () => {
    const res = await send('GET', '/postmortems?limit=abc');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /postmortems since', () => {
  const at = ['2026-06-15T12:00:00.000Z', '2026-06-15T13:00:00.000Z', '2026-06-15T14:00:00.000Z'];
  const seed = async (): Promise<[number, number, number]> => {
    const out: number[] = [];
    for (const [i, t] of at.entries()) {
      clock = new Date(t);
      out.push(await postmortem(i === 1 ? svcB : svcA));
    }
    return [out[0]!, out[1]!, out[2]!];
  };

  it('is inclusive at an exact created_at and excludes earlier ones', async () => {
    const [a, b, c] = await seed();
    expect(await ids(`?since=${at[1]}`)).toEqual([c, b]);
    expect(await ids(`?since=2026-06-15T13:00:00.001Z`)).toEqual([c]);
    expect(await ids(`?since=${at[0]}`)).toEqual([c, b, a]);
  });

  it('normalises an offset to UTC', async () => {
    const [, b, c] = await seed();
    expect(await ids('?since=2026-06-15T15:00:00%2B02:00')).toEqual([c, b]);
  });

  it('combines with state, service_id, order and limit', async () => {
    const [a, b, c] = await seed();
    await fill(c);
    await send('POST', `/postmortems/${c}/submit`);
    expect(await ids(`?since=${at[1]}&state=in_review`)).toEqual([c]);
    expect(await ids(`?since=${at[1]}&service_id=${svcB}`)).toEqual([b]);
    expect(await ids(`?since=${at[0]}&order=asc`)).toEqual([a, b, c]);
    expect(await ids(`?since=${at[0]}&limit=1`)).toEqual([c]);
  });

  it('counts X-Total-Count after since and before limit', async () => {
    await seed();
    const res = await send('GET', `/postmortems?since=${at[1]}&limit=1`);
    expect((await json<unknown[]>(res)).length).toBe(1);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('returns [] and a zero total for a far-future since', async () => {
    await seed();
    const res = await send('GET', '/postmortems?since=2030-01-01T00:00:00Z');
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('gives a different ETag for filtered and unfiltered bodies', async () => {
    await seed();
    const all = await send('GET', '/postmortems');
    const some = await send('GET', `/postmortems?since=${at[1]}`);
    expect(some.headers.get('etag')).not.toBe(all.headers.get('etag'));
  });

  it.each([
    ['garbage', 'garbage'],
    ['offset-less', '2026-06-15T12:00:00'],
    ['date-only', '2026-06-15'],
    ['empty', ''],
    ['impossible date', '2026-13-45T00:00:00Z'],
  ])('is a 400 naming since for %s', async (_n, v) => {
    await seed();
    const res = await send('GET', `/postmortems?since=${encodeURIComponent(v)}`);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('since');
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});

describe('unknown query parameters', () => {
  it('GET /postmortems?state=draft returns 200 with a known parameter', async () => {
    const res = await send('GET', '/postmortems?state=draft');
    expect(res.status).toBe(200);
  });

  it('GET /postmortems?foo=bar returns 400 with an unknown parameter', async () => {
    const res = await send('GET', '/postmortems?foo=bar');
    expect(res.status).toBe(400);
    const body = (await json(res)) as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('foo');
  });

  it('GET /postmortems?state=draft&foo=1 returns 400 with a known and unknown parameter together', async () => {
    const res = await send('GET', '/postmortems?state=draft&foo=1');
    expect(res.status).toBe(400);
    const body = (await json(res)) as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('foo');
  });

  it('GET /postmortems?foo=bar has no ETag or X-Total-Count header', async () => {
    const res = await send('GET', '/postmortems?foo=bar');
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});
