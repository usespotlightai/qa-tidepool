import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const list = (headers: Record<string, string> = {}, qs = '') => app.request(`/incidents${qs}`, { headers });
const withId = (id: string, others: Record<string, string> = {}) => ({ ...others, 'x-request-id': id });

describe('GET /incidents X-Request-Id', () => {
  it('sends none when the request has none', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes a valid id', async () => {
    const res = await list(withId('req-abc 123'));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await list(withId('a'.repeat(128)))).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await list(withId('a'.repeat(129)))).headers.has('x-request-id')).toBe(false);
  });

  it.each([['empty', ''], ['DEL', 'ab\x7fcd'], ['non-ASCII', 'café']])('does not echo %s and still answers 200', async (_n, id) => {
    const res = await list(withId(id));
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a paged list', async () => {
    const res = await list(withId('page-1'), '?paged=true&limit=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('page-1');
  });

  it('echoes on a 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list(withId('not-modified', { 'if-none-match': etag }));
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('not-modified');
  });

  // The first 400 comes from the query validator, the second from the paging check in the handler.
  it.each([['an unknown query key', '?bogus=1'], ['a bad paged limit', '?paged=true&limit=0']])('echoes on a 400 for %s', async (_n, qs) => {
    const res = await list(withId('bad-query'), qs);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('bad-query');
  });

  it('sends none on a 400 with an invalid id', async () => {
    const res = await list(withId('ab\x7fcd'), '?paged=true&limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});
