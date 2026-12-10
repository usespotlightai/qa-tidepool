import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let id: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (headers: Record<string, string> = {}, path = `/incidents/${id}`) => send('GET', path, undefined, headers);
const etagOf = async () => (await get()).headers.get('etag') as string;

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  id = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'one', severity: 'SEV3' }))).id;
});

describe('GET /incidents/:id ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
    expect((await json<{ id: number }>(res)).id).toBe(id);
  });

  it('answers 304 with no body, the ETag and no-store when If-None-Match matches', async () => {
    const etag = await etagOf();
    const res = await get({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 200 with the full body on a mismatch', async () => {
    const res = await get({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect((await json<{ id: number }>(res)).id).toBe(id);
  });

  it('accepts *, a list of tags and the strong form', async () => {
    const etag = await etagOf();
    expect((await get({ 'if-none-match': '*' })).status).toBe(304);
    expect((await get({ 'if-none-match': `W/"x", ${etag}` })).status).toBe(304);
    expect((await get({ 'if-none-match': etag.slice(2) })).status).toBe(304);
  });

  it('changes the ETag after a PATCH and after an acknowledge', async () => {
    const e0 = await etagOf();
    await send('PATCH', `/incidents/${id}`, { title: 'renamed' });
    const e1 = await etagOf();
    expect(e1).not.toBe(e0);
    expect((await get({ 'if-none-match': e0 })).status).toBe(200);
    await send('POST', `/incidents/${id}/acknowledge`);
    const e2 = await etagOf();
    expect(e2).not.toBe(e1);
    expect((await get({ 'if-none-match': e1 })).status).toBe(200);
  });

  it('gives no ETag and never 304 on 404 or a non-numeric id', async () => {
    for (const path of ['/incidents/9999', '/incidents/abc']) {
      const res = await get({ 'if-none-match': '*' }, path);
      expect(res.status).toBe(404);
      expect(res.headers.get('etag')).toBeNull();
    }
  });
});
