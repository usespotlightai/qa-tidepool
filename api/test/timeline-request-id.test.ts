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
const list = (path = `/incidents/${inc}/timeline`, headers: Record<string, string> = {}) => send('GET', path, undefined, headers);

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/timeline`, { body: 'first' });
});

describe('GET /incidents/:id/timeline X-Request-Id', () => {
  it('echoes a valid id on 200', async () => {
    const res = await list(undefined, { 'x-request-id': 'req-abc 123' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('sends none when the request has none', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await list(undefined, { 'x-request-id': 'a'.repeat(128) })).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await list(undefined, { 'x-request-id': 'a'.repeat(129) })).headers.has('x-request-id')).toBe(false);
  });

  it('does not echo a non-printable or non-ASCII value', async () => {
    for (const v of ['ab\x7fcd', 'café']) {
      const res = await list(undefined, { 'x-request-id': v });
      expect(res.status).toBe(200);
      expect(res.headers.has('x-request-id')).toBe(false);
    }
  });

  it('does not echo an empty value', async () => {
    const res = await list(undefined, { 'x-request-id': '' });
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list(undefined, { 'if-none-match': etag, 'x-request-id': 'r1' });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('r1');
  });

  it('echoes on a validation error', async () => {
    const res = await list(`/incidents/${inc}/timeline?limit=0`, { 'x-request-id': 'r2' });
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('r2');
  });

  it('echoes on an unknown incident', async () => {
    const res = await list('/incidents/999/timeline', { 'x-request-id': 'r3' });
    expect(res.status).toBe(404);
    expect(res.headers.get('x-request-id')).toBe('r3');
  });

  it('does not echo on POST', async () => {
    const res = await send('POST', `/incidents/${inc}/timeline`, { body: 'n' }, { 'x-request-id': 'r4' });
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});
