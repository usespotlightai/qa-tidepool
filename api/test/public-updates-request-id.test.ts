import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let incidentId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const url = (id: number | string = incidentId) => `/incidents/${id}/public-updates`;

const makeIncident = async (): Promise<number> => {
  const i = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV2' });
  return ((await i.json()) as { id: number }).id;
};

const get = (id?: string, path = url()) =>
  app.request(path, id === undefined ? {} : { headers: { 'x-request-id': id } });

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  incidentId = await makeIncident();
});

describe('GET /incidents/:id/public-updates X-Request-Id', () => {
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
    const res = await app.request(url(), {
      headers: { 'if-none-match': first.headers.get('etag') as string, 'x-request-id': 'abc' },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 304 without the header', async () => {
    const first = await get();
    const res = await app.request(url(), { headers: { 'if-none-match': first.headers.get('etag') as string } });
    expect(res.status).toBe(304);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 400', async () => {
    const res = await get('abc', url() + '?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 400 with an invalid id', async () => {
    const res = await get('ab\x7fcd', url() + '?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 404', async () => {
    const res = await get('abc', url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-request-id')).toBe('abc');
  });

  it('sends none on a 404 with an invalid id', async () => {
    const res = await get('ab\x7fcd', url(9999));
    expect(res.status).toBe(404);
    expect(res.headers.has('x-request-id')).toBe(false);
  });
});
