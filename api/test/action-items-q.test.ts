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

const seed = async (name: string, team: string, items: { title: string; owner?: string }[]) => {
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: team }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  for (const it of items) {
    await send('POST', `/postmortems/${pm}/action-items`, { title: it.title, owner_email: it.owner ?? 'ann@example.io', due_date: '2026-07-01' });
  }
};

const titles = async (res: Response) => (await json<{ title: string }[]>(res)).map((i) => i.title);

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  await seed('checkout', 'Alpha', [{ title: 'Rollback runbook' }, { title: 'Add alert' }, { title: 'Test rollback drill', owner: 'bob@example.io' }]);
  await seed('search', 'Beta', [{ title: 'Rollback index' }, { title: '100% done_ok' }]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /action-items?q=', () => {
  it('matches a case-insensitive substring and counts the matches', async () => {
    const res = await send('GET', '/action-items?q=ROLL');
    expect(res.status).toBe(200);
    expect((await titles(res)).sort()).toEqual(['Rollback index', 'Rollback runbook', 'Test rollback drill']);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('counts all matches with limit and applies offset after the filter', async () => {
    const res = await send('GET', '/action-items?q=rollback&limit=1');
    expect(await titles(res)).toHaveLength(1);
    expect(res.headers.get('X-Total-Count')).toBe('3');
    const paged = await send('GET', '/action-items?q=rollback&offset=2');
    expect(await titles(paged)).toHaveLength(1);
    expect(paged.headers.get('X-Total-Count')).toBe('3');
  });

  it('combines with other filters', async () => {
    expect(await titles(await send('GET', '/action-items?q=rollback&team=Beta'))).toEqual(['Rollback index']);
    expect(await titles(await send('GET', '/action-items?q=rollback&owner=bob@example.io'))).toEqual(['Test rollback drill']);
    expect(await titles(await send('GET', '/action-items?q=rollback&status=done'))).toEqual([]);
  });

  it('returns 200 [] and a zero count with no match', async () => {
    const res = await send('GET', '/action-items?q=zzz');
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual([]);
    expect(res.headers.get('X-Total-Count')).toBe('0');
  });

  it('treats % and _ literally', async () => {
    expect(await titles(await send('GET', '/action-items?q=%25'))).toEqual(['100% done_ok']);
    expect(await titles(await send('GET', '/action-items?q=_'))).toEqual(['100% done_ok']);
  });

  it('trims q', async () => {
    expect(await titles(await send('GET', '/action-items?q=%20alert%20'))).toEqual(['Add alert']);
  });

  it('rejects a blank, whitespace-only or repeated q with 400', async () => {
    for (const path of ['/action-items?q=', '/action-items?q=%20%20']) {
      const res = await send('GET', path);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('q');
    }
    expect((await send('GET', '/action-items?q=a&q=b')).status).toBe(400);
    expect((await send('GET', '/action-items?q=a&bogus=1')).status).toBe(400);
  });

  it('changes the ETag and logs q', async () => {
    const a = await send('GET', '/action-items?q=alert');
    const b = await send('GET', '/action-items');
    expect(a.headers.get('ETag')).not.toBe(b.headers.get('ETag'));
    expect(logSpy.mock.calls.some((c: unknown[]) => String(c[0]).includes('q="alert"'))).toBe(true);
  });
});
