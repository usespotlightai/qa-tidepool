import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const titles = async (path: string) => (await json<{ title: string }[]>(await send('GET', path))).map((i) => i.title).sort();
const make = async (title: string, extra: Record<string, unknown> = {}) =>
  (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title, severity: 'SEV3', ...extra }))).id;
const watch = (id: number, watchers: string[]) => send('PUT', `/incidents/${id}/watchers`, { watchers });

let a: number;
beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  a = await make('Checkout timeout');
  const b = await make('Disk full', { severity: 'SEV1' });
  const c = await make('Unwatched');
  void c;
  await watch(a, ['Ann@X.io', 'z@x.io']);
  await watch(b, ['ann@x.io', 'other@x.io']);
});

afterEach(() => vi.restoreAllMocks());

describe('GET /incidents?watcher=', () => {
  it('returns only incidents watched by the address', async () => {
    expect(await titles('/incidents?watcher=z@x.io')).toEqual(['Checkout timeout']);
    expect(await titles('/incidents?watcher=other@x.io')).toEqual(['Disk full']);
  });

  it('is case-insensitive and trims', async () => {
    expect(await titles('/incidents?watcher=ann@x.IO')).toEqual(['Checkout timeout', 'Disk full']);
    expect(await titles('/incidents?watcher=%20ann@x.io%20')).toEqual(['Checkout timeout', 'Disk full']);
  });

  it('gives [] for an unknown or malformed address', async () => {
    expect(await titles('/incidents?watcher=nobody@x.io')).toEqual([]);
    expect(await titles('/incidents?watcher=not-an-email')).toEqual([]);
  });

  it('400s naming watcher on blank, empty, repeated or over-long values', async () => {
    for (const q of ['watcher=', 'watcher=%20', 'watcher=a@x.io&watcher=b@x.io', `watcher=${'a'.repeat(255)}`]) {
      const res = await send('GET', `/incidents?${q}`);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('watcher');
    }
  });

  it('combines with the other filters', async () => {
    expect(await titles('/incidents?watcher=ann@x.io&severity=SEV1')).toEqual(['Disk full']);
    expect(await titles('/incidents?watcher=ann@x.io&q=check')).toEqual(['Checkout timeout']);
    expect(await titles('/incidents?watcher=ann@x.io&status=resolved')).toEqual([]);
  });

  it('counts only matches when paged', async () => {
    const res = await send('GET', '/incidents?watcher=ann@x.io&paged=true&limit=1');
    expect(res.headers.get('X-Total-Count')).toBe('2');
    const p1 = await json<{ items: { title: string }[]; next_cursor: string }>(res);
    expect(p1.items).toHaveLength(1);
    const p2 = await json<{ items: { title: string }[]; next_cursor: string | null }>(
      await send('GET', `/incidents?watcher=ann@x.io&paged=true&limit=1&cursor=${encodeURIComponent(p1.next_cursor)}`),
    );
    expect(p2.items).toHaveLength(1);
    expect(p2.items[0]?.title).not.toBe(p1.items[0]?.title);
    expect(p2.next_cursor).toBeNull();
  });

  it('drops an incident once the watcher is removed', async () => {
    await watch(a, ['z@x.io']);
    expect(await titles('/incidents?watcher=ann@x.io')).toEqual(['Disk full']);
  });

  it('logs watcher_set but not the address', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await send('GET', '/incidents?watcher=ann@x.io');
    await send('GET', '/incidents');
    const lines = [...log.mock.calls, ...info.mock.calls].map((c) => String(c[0]));
    expect(lines.some((l) => l.includes('watcher_set=true'))).toBe(true);
    expect(lines.some((l) => l.includes('watcher_set=false'))).toBe(true);
    expect(lines.join('\n')).not.toContain('ann@x.io');
  });
});
