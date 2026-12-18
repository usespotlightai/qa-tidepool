import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const service = async (name: string, owner_team: string) =>
  (await json<{ id: number }>(await send('POST', '/services', { name, owner_team }))).id;
const postmortem = async (svc: number, summary?: string) => {
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const id = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  if (summary !== undefined) await send('PATCH', `/postmortems/${id}`, { summary });
  return id;
};
const ids = async (qs: string) => (await json<{ id: number }[]>(await send('GET', `/postmortems${qs}`))).map((p) => p.id);

let a: number;
let b: number;
let c: number;
let empty: number;

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const s1 = await service('checkout', 'platform');
  const s2 = await service('search', 'growth');
  a = await postmortem(s1, 'Database failover was slow');
  b = await postmortem(s2, 'Cache hit rate fell to 100% overnight');
  c = await postmortem(s2, 'The database_pool was exhausted');
  empty = await postmortem(s1);
});

describe('GET /postmortems?q=', () => {
  it('matches the summary case-insensitively', async () => {
    expect((await ids('?q=DATABASE&order=asc'))).toEqual([a, c]);
  });

  it('returns [] and X-Total-Count 0 when nothing matches', async () => {
    const res = await send('GET', '/postmortems?q=zzz');
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('counts all matches in X-Total-Count despite limit and offset', async () => {
    const res = await send('GET', '/postmortems?q=database&order=asc&limit=1&offset=1');
    expect((await json<{ id: number }[]>(res)).map((p) => p.id)).toEqual([c]);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('treats % and _ literally', async () => {
    expect(await ids('?q=100%25')).toEqual([b]);
    expect(await ids('?q=%25')).toEqual([b]);
    expect(await ids('?q=database_pool')).toEqual([c]);
    expect(await ids('?q=database_')).toEqual([c]);
    expect(await ids('?q=_')).toEqual([c]);
  });

  it('trims q', async () => {
    expect(await ids('?q=%20failover%20')).toEqual([a]);
  });

  it('combines with other filters', async () => {
    expect(await ids('?q=database&team=growth')).toEqual([c]);
    expect(await ids('?q=database&state=published')).toEqual([]);
    expect(await ids('?q=database&state=draft&order=asc')).toEqual([a, c]);
  });

  it('never matches an empty summary', async () => {
    expect(await ids('?q=a')).not.toContain(empty);
  });

  it('400s for blank, whitespace-only, over-long and repeated q', async () => {
    for (const qs of ['?q=', '?q=%20%20', `?q=${'a'.repeat(201)}`, '?q=a&q=b']) {
      const res = await send('GET', `/postmortems${qs}`);
      expect(res.status, qs).toBe(400);
      expect((await json<{ issues: { path: unknown[] }[] }>(res)).issues[0]!.path).toEqual(['q']);
    }
    expect((await send('GET', `/postmortems?q=${'a'.repeat(200)}`)).status).toBe(200);
  });

  it('logs the length of q, not its text', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', '/postmortems?q=failover');
    await send('GET', '/postmortems');
    const lines = spy.mock.calls.map((x) => String(x[0])).filter((l) => l.startsWith('postmortems.listed'));
    spy.mockRestore();
    expect(lines[0]).toContain(' q=8 ');
    expect(lines[0]).not.toContain('failover');
    expect(lines[1]).toContain(' q=- ');
  });
});
