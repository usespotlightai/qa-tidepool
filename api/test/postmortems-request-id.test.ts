import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/postmortems${qs}`, undefined, headers);

// Built once: every test only reads.
beforeAll(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  await send('POST', `/incidents/${inc}/postmortem`);
});

describe('GET /postmortems X-Request-Id', () => {
  it('sends none without the header', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes a valid id', async () => {
    const res = await list({ 'x-request-id': 'req-abc 123' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await list({ 'x-request-id': 'a'.repeat(128) })).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await list({ 'x-request-id': 'a'.repeat(129) })).headers.has('x-request-id')).toBe(false);
  });

  it.each([['empty', ''], ['DEL', 'ab\x7fcd'], ['non-ASCII', 'café']])('does not echo %s', async (_n, id) => {
    const res = await list({ 'x-request-id': id });
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag, 'x-request-id': 'abc' });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('echoes on a 400', async () => {
    const res = await list({ 'x-request-id': 'abc' }, '?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 400 with an invalid id', async () => {
    const res = await list({ 'x-request-id': 'ab\x7fcd' }, '?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});
