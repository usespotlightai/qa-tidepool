import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;
let itemId: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/action-items${qs}`, undefined, headers);
const etagOf = async () => (await list()).headers.get('etag') as string;
const item = { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' };

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  itemId = (await json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, item))).id;
});

describe('GET /action-items ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const first = await list();
    const etag = first.headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('x-total-count')).toBe(first.headers.get('x-total-count'));
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 200 with the full body on a mismatch', async () => {
    const res = await list({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toHaveLength(1);
    expect(res.headers.get('etag')).toMatch(/^W\//);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('uses weak comparison, lists and *', async () => {
    const etag = await etagOf();
    expect((await list({ 'if-none-match': etag.slice(2) })).status).toBe(304);
    expect((await list({ 'if-none-match': `W/"x", ${etag}` })).status).toBe(304);
    expect((await list({ 'if-none-match': '*' })).status).toBe(304);
  });

  it('changes after a PATCH or POST', async () => {
    const old = await etagOf();
    await send('PATCH', `/action-items/${itemId}`, { status: 'done' });
    const patched = await list({ 'if-none-match': old });
    expect(patched.status).toBe(200);
    const mid = patched.headers.get('etag') as string;
    expect(mid).not.toBe(old);
    await send('POST', `/postmortems/${pm}/action-items`, item);
    const posted = await list({ 'if-none-match': mid });
    expect(posted.status).toBe(200);
    expect(posted.headers.get('etag')).not.toBe(mid);
  });

  it('differs per filter', async () => {
    const all = await etagOf();
    const res = await list({ 'if-none-match': all }, '?status=done');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(all);
  });

  it('never sends an ETag on 400', async () => {
    const bad = await list({ 'if-none-match': '*' }, '?bogus=1');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('etag')).toBeNull();
  });
});
