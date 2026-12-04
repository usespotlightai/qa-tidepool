import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = () => new Date('2026-06-15T12:00:00Z');
const newApp = () => createApp(openDb(':memory:'), { now });

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/action-items${qs}`, undefined, headers);
const item = { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' };

// Built once: every test reads, and the one that writes (POST) does not change what the others assert.
beforeAll(async () => {
  app = newApp();
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await send('POST', `/postmortems/${pm}/action-items`, item);
});

describe('GET /action-items X-Request-Id', () => {
  it('echoes a valid id on 200', async () => {
    const res = await list({ 'x-request-id': 'req-abc 123' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('sends none when the request has none', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await list({ 'x-request-id': 'a'.repeat(128) })).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await list({ 'x-request-id': 'a'.repeat(129) })).headers.has('x-request-id')).toBe(false);
  });

  it('does not echo a non-printable or non-ASCII value, and still answers 200', async () => {
    for (const v of ['ab\x7fcd', 'café']) {
      const res = await list({ 'x-request-id': v });
      expect(res.status).toBe(200);
      expect(res.headers.has('x-request-id')).toBe(false);
    }
  });

  it('does not echo an empty value', async () => {
    const res = await list({ 'x-request-id': '' });
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag, 'x-request-id': 'r1' });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('r1');
  });

  it('echoes on a validation error', async () => {
    const res = await list({ 'x-request-id': 'r2' }, '?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('r2');
  });

  it('echoes on an empty list', async () => {
    const res = await newApp().request('/action-items', { headers: { 'x-request-id': 'r3' } });
    expect(res.status).toBe(200);
    expect(await json<unknown[]>(res)).toEqual([]);
    expect(res.headers.get('x-request-id')).toBe('r3');
  });

  it('does not echo on POST', async () => {
    const res = await send('POST', `/postmortems/${pm}/action-items`, item, { 'x-request-id': 'r4' });
    expect(res.status).toBe(201);
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});
