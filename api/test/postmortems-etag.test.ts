import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/postmortems${qs}`, undefined, headers);
const etagOf = async (qs = '') => (await list({}, qs)).headers.get('etag') as string;

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
});

describe('GET /postmortems ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = await etagOf();
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 200 with the full body on a mismatch', async () => {
    const res = await list({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toHaveLength(1);
    expect(res.headers.get('etag')).toMatch(/^W\//);
  });

  it('uses weak comparison, lists and *', async () => {
    const etag = await etagOf();
    expect((await list({ 'if-none-match': etag.slice(2) })).status).toBe(304);
    expect((await list({ 'if-none-match': `W/"x", ${etag}` })).status).toBe(304);
    expect((await list({ 'if-none-match': '*' })).status).toBe(304);
  });

  it('changes after a PATCH', async () => {
    const old = await etagOf();
    await send('PATCH', `/postmortems/${pm}`, { summary: 'changed' });
    const res = await list({ 'if-none-match': old });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(old);
  });

  it('differs per filter', async () => {
    const all = await etagOf();
    const res = await list({ 'if-none-match': all }, '?state=published');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(all);
  });

  it('never sends an ETag on 400', async () => {
    const bad = await list({ 'if-none-match': '*' }, '?limit=0');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('etag')).toBeNull();
    expect(bad.headers.get('cache-control')).toBe('no-store');
  });
});
