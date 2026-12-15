import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const seed = async (name: string, team: string, items: { due: string; owner?: string }[]) => {
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: team }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  for (const it of items) {
    await send('POST', `/postmortems/${pm}/action-items`, { title: `${name} item`, owner_email: it.owner ?? 'ann@example.io', due_date: it.due });
  }
  return svc;
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  await seed('checkout', 'Alpha', [{ due: '2026-06-01' }, { due: '2026-07-01' }, { due: '2026-07-02' }]);
  await seed('search', 'Beta', [{ due: '2026-06-02' }]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /action-items?team=', () => {
  it('returns only items of that team', async () => {
    const res = await send('GET', '/action-items?team=Alpha');
    expect(res.status).toBe(200);
    const items = await json<{ service_name: string }[]>(res);
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.service_name === 'checkout')).toBe(true);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('returns 200 [] for an unknown team and a different-case team', async () => {
    for (const t of ['Nope', 'alpha']) {
      const res = await send('GET', `/action-items?team=${t}`);
      expect(res.status).toBe(200);
      expect(await json<unknown[]>(res)).toEqual([]);
      expect(res.headers.get('X-Total-Count')).toBe('0');
    }
  });

  it('rejects blank and repeated team', async () => {
    for (const q of ['team=', 'team=%20', 'team=Alpha&team=Beta']) {
      expect((await send('GET', `/action-items?${q}`)).status).toBe(400);
    }
  });

  it('combines with other filters and keeps the total pre-paging', async () => {
    const overdue = await send('GET', '/action-items?team=Alpha&overdue=true');
    expect(await json<unknown[]>(overdue)).toHaveLength(1);
    expect(overdue.headers.get('X-Total-Count')).toBe('1');
    const paged = await send('GET', '/action-items?team=Alpha&status=open&limit=1&offset=1');
    expect(await json<unknown[]>(paged)).toHaveLength(1);
    expect(paged.headers.get('X-Total-Count')).toBe('3');
  });

  it('answers 304 for a matching If-None-Match', async () => {
    const first = await send('GET', '/action-items?team=Alpha');
    const etag = first.headers.get('ETag')!;
    const res = await send('GET', '/action-items?team=Alpha', undefined, { 'if-none-match': etag });
    expect(res.status).toBe(304);
  });

  it('logs the team', async () => {
    await send('GET', '/action-items?team=Alpha');
    const calls = logSpy.mock.calls.filter((c: unknown[]) => String(c[0]).startsWith('action_items.listed'));
    expect(String(calls[0][0])).toContain('team=Alpha');
  });
});

describe('GET /action-items/summary?team=', () => {
  type Row = { owner_email: string; open: number; overdue: number; done: number };

  it('counts only that team’s items', async () => {
    const res = await send('GET', '/action-items/summary?team=Alpha');
    expect(res.status).toBe(200);
    expect(await json<Row[]>(res)).toEqual([{ owner_email: 'ann@example.io', open: 3, overdue: 1, done: 0 }]);
    const beta = await json<Row[]>(await send('GET', '/action-items/summary?team=Beta'));
    expect(beta).toEqual([{ owner_email: 'ann@example.io', open: 1, overdue: 1, done: 0 }]);
  });

  it('gives empty results for an unknown or different-case team', async () => {
    for (const t of ['Nope', 'alpha']) {
      expect(await json<unknown>(await send('GET', `/action-items/summary?team=${t}`))).toEqual([]);
      expect(await json<unknown>(await send('GET', `/action-items/summary?team=${t}&by=owner`))).toEqual({ summary: [], byOwner: [] });
    }
  });

  it('ANDs team with service_id', async () => {
    expect(await json<unknown>(await send('GET', '/action-items/summary?team=Alpha&service_id=2'))).toEqual([]);
    const ok = await json<Row[]>(await send('GET', '/action-items/summary?team=Alpha&service_id=1'));
    expect(ok[0]?.open).toBe(3);
  });

  it('rejects blank and repeated team, and leaves the unfiltered summary unchanged', async () => {
    for (const q of ['team=', 'team=%20', 'team=Alpha&team=Beta']) {
      expect((await send('GET', `/action-items/summary?${q}`)).status).toBe(400);
    }
    const all = await json<Row[]>(await send('GET', '/action-items/summary'));
    expect(all).toEqual([{ owner_email: 'ann@example.io', open: 4, overdue: 2, done: 0 }]);
  });
});
