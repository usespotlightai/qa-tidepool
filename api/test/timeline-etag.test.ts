import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let inc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/incidents/${inc}/timeline${qs}`, undefined, headers);
const etagOf = async (qs = '') => (await list({}, qs)).headers.get('etag') as string;

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/timeline`, { body: 'first' });
});

describe('GET /incidents/:id/timeline ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers a matching If-None-Match with an empty 304', async () => {
    const etag = await etagOf();
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
  });

  it('answers a mismatch with the full body', async () => {
    const res = await list({ 'if-none-match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect((await json<unknown[]>(res)).length).toBeGreaterThan(0);
  });

  it('matches the strong form, *, and a list', async () => {
    const etag = await etagOf();
    expect((await list({ 'if-none-match': etag.slice(2) })).status).toBe(304);
    expect((await list({ 'if-none-match': '*' })).status).toBe(304);
    expect((await list({ 'if-none-match': `W/"a", ${etag}` })).status).toBe(304);
  });

  it('changes after a new note', async () => {
    const old = await etagOf();
    await send('POST', `/incidents/${inc}/timeline`, { body: 'second' });
    expect(await etagOf()).not.toBe(old);
    expect((await list({ 'if-none-match': old })).status).toBe(200);
  });

  it('differs between order=asc and order=desc', async () => {
    await send('POST', `/incidents/${inc}/timeline`, { body: 'second' });
    expect(await etagOf('?order=asc')).not.toBe(await etagOf('?order=desc'));
  });

  it('never answers 404 or 400 with 304', async () => {
    const etag = await etagOf();
    const missing = await send('GET', '/incidents/9999/timeline', undefined, { 'if-none-match': etag });
    expect(missing.status).toBe(404);
    expect((await list({ 'if-none-match': etag }, '?limit=0')).status).toBe(400);
  });
});
