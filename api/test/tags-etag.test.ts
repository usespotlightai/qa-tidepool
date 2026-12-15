import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/tags${qs}`, undefined, headers);
const etagOf = async (qs = '') => (await list({}, qs)).headers.get('etag') as string;
const create = async (title: string) => (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title, severity: 'SEV3' }))).id;
const setTags = (id: number, tags: string[]) => send('PUT', `/incidents/${id}/tags`, { tags });

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
});

describe('GET /tags ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const a = await create('one');
    const b = await create('two');
    await setTags(a, ['web', 'db']);
    await setTags(b, ['db']);

    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
    expect(await json<unknown[]>(res)).toHaveLength(2);
  });

  it('answers 304 with no body and keeps the headers when If-None-Match matches', async () => {
    const a = await create('one');
    await setTags(a, ['web']);

    const etag = await etagOf();
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('vary')).toContain('Accept-Encoding');
    expect(res.headers.get('x-total-count')).toBe('1');
  });

  it('answers 200 with the full body on a mismatch', async () => {
    const a = await create('one');
    await setTags(a, ['web']);

    const res = await list({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toHaveLength(1);
  });

  it('matches `*`, a list and a strong form', async () => {
    const a = await create('one');
    await setTags(a, ['web']);

    const etag = await etagOf();
    expect((await list({ 'if-none-match': '*' })).status).toBe(304);
    expect((await list({ 'if-none-match': `W/"nope", ${etag}` })).status).toBe(304);
    expect((await list({ 'if-none-match': etag.slice(2) })).status).toBe(304);
  });

  it('has a different ETag with q= filter', async () => {
    const a = await create('one');
    await setTags(a, ['web', 'pay']);

    const bare = await etagOf();
    const filtered = await etagOf('?q=w');
    expect(filtered).not.toBe(bare);
  });

  it('answers 304 for ?q= on a match', async () => {
    const a = await create('one');
    await setTags(a, ['web']);

    const etag = await etagOf('?q=w');
    const res = await list({ 'if-none-match': etag }, '?q=w');
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
  });

  it('changes the ETag when tags are modified', async () => {
    const a = await create('one');
    await setTags(a, ['web']);
    const etag = await etagOf();

    await setTags(a, ['db']);
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).not.toBe(etag);
  });

  it('does not send an ETag on a 400', async () => {
    const res = await list({}, '?q=a&q=b');
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-total-count')).toBeNull();
  });

  it('never returns 304 on a 400', async () => {
    const res = await list({ 'if-none-match': '*' }, '?q=a&q=b');
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
  });
});
