import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

const get = (id?: string, path = '/maintenance') =>
  app.request(path, id === undefined ? {} : { headers: { 'x-request-id': id } });

describe('GET /maintenance X-Request-Id', () => {
  it('sends none without the header', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes a valid id', async () => {
    const res = await get('req-abc 123');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await get('a'.repeat(128))).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await get('a'.repeat(129))).headers.has('x-request-id')).toBe(false);
  });

  it.each([['empty', ''], ['DEL', 'ab\x7fcd'], ['non-ASCII', 'café']])('does not echo %s', async (_n, id) => {
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 304', async () => {
    const first = await get();
    const res = await app.request('/maintenance', {
      headers: { 'if-none-match': first.headers.get('etag') as string, 'x-request-id': 'abc' },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 304 without the header', async () => {
    const first = await get();
    const res = await app.request('/maintenance', { headers: { 'if-none-match': first.headers.get('etag') as string } });
    expect(res.status).toBe(304);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 400', async () => {
    const res = await get('abc', '/maintenance?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 400 with an invalid id', async () => {
    const res = await get('ab\x7fcd', '/maintenance?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});

describe('GET /services/:id/maintenance X-Request-Id', () => {
  let svc: number;

  beforeEach(async () => {
    const res = await app.request('/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a', owner_team: 't' }),
    });
    svc = ((await res.json()) as { id: number }).id;
  });

  const path = (query = '') => `/services/${svc}/maintenance${query}`;
  const unknown = '/services/9999/maintenance';

  it('sends none without the header', async () => {
    const res = await get(undefined, path());
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes a valid id', async () => {
    const res = await get('req-abc 123', path());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await get('a'.repeat(128), path())).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await get('a'.repeat(129), path())).headers.has('x-request-id')).toBe(false);
  });

  it.each([['empty', ''], ['DEL', 'ab\x7fcd'], ['non-ASCII', 'café']])('does not echo %s', async (_n, id) => {
    const res = await get(id, path());
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 304', async () => {
    const first = await get(undefined, path());
    const res = await app.request(path(), {
      headers: { 'if-none-match': first.headers.get('etag') as string, 'x-request-id': 'abc' },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 304 without the header', async () => {
    const first = await get(undefined, path());
    const res = await app.request(path(), { headers: { 'if-none-match': first.headers.get('etag') as string } });
    expect(res.status).toBe(304);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 400', async () => {
    const res = await get('abc', path('?limit=0'));
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 400 with an invalid id', async () => {
    const res = await get('ab\x7fcd', path('?limit=0'));
    expect(res.status).toBe(400);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 404', async () => {
    const res = await get('abc', unknown);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 404 with an invalid id', async () => {
    const res = await get('ab\x7fcd', unknown);
    expect(res.status).toBe(404);
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});
