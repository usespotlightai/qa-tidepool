import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let clock: Date;
let itemId: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (headers: Record<string, string> = {}, id: number | string = itemId) => send('GET', `/action-items/${id}`, undefined, headers);
const etagOf = async () => (await get()).headers.get('etag') as string;
const item = { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' };

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  itemId = (await json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, item))).id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /action-items/:id ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await json<{ id: number; overdue: boolean }>(res)).toMatchObject({ id: itemId, overdue: false });
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers 304 with no body when If-None-Match matches, keeping no-store and nosniff', async () => {
    const etag = await etagOf();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await get({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const lines = log.mock.calls.map((a) => String(a[0]));
    expect(lines.some((l) => l.startsWith(`action_item.not_modified `) && l.includes(`action_item_id=${itemId} `))).toBe(true);
    expect(lines.some((l) => l.startsWith('action_item.fetched'))).toBe(false);
  });

  it('answers 200 with the full body on a mismatch', async () => {
    const res = await get({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(await json<{ id: number }>(res)).toMatchObject({ id: itemId });
    expect(res.headers.get('etag')).toMatch(/^W\//);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('uses weak comparison, lists and *', async () => {
    const etag = await etagOf();
    expect((await get({ 'if-none-match': etag.slice(2) })).status).toBe(304);
    expect((await get({ 'if-none-match': `W/"x", ${etag}` })).status).toBe(304);
    expect((await get({ 'if-none-match': '*' })).status).toBe(304);
  });

  it('changes after a PATCH', async () => {
    const old = await etagOf();
    await send('PATCH', `/action-items/${itemId}`, { title: 'renamed' });
    const res = await get({ 'if-none-match': old });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(old);
  });

  it('changes when the clock passes due_date and overdue flips', async () => {
    const old = await etagOf();
    clock = new Date('2026-07-02T12:00:00Z');
    const res = await get({ 'if-none-match': old });
    expect(res.status).toBe(200);
    expect((await json<{ overdue: boolean }>(res)).overdue).toBe(true);
    expect(res.headers.get('etag')).not.toBe(old);
  });

  it('never sends an ETag on 404', async () => {
    for (const id of [9999, 'abc']) {
      const res = await get({ 'if-none-match': '*' }, id);
      expect(res.status).toBe(404);
      expect(res.headers.get('etag')).toBeNull();
    }
  });
});
