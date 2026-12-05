import { beforeEach, describe, expect, it } from 'vitest';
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
const headerNames = [
  'etag',
  'x-total-count',
  'cache-control',
  'content-type',
  'content-language',
  'x-content-type-options',
  'x-frame-options',
  'cross-origin-resource-policy',
];
const errorHeaderNames = ['content-type', 'cache-control', 'x-content-type-options'];

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  await send('POST', `/services/${svc}/maintenance`, {
    title: 'upgrade',
    starts_at: '2026-06-16T02:00:00Z',
    ends_at: '2026-06-16T03:00:00Z',
  });
});

describe('HEAD /maintenance', () => {
  it('answers 200 with the same headers as GET and no body', async () => {
    const get = await send('GET', '/maintenance');
    const head = await send('HEAD', '/maintenance');
    expect(get.status).toBe(200);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const name of headerNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
    expect(head.headers.get('x-total-count')).toBe('1');
    expect(head.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
  });

  it('keeps X-Total-Count at the total on a limited page', async () => {
    const head = await send('HEAD', '/maintenance?limit=1&offset=1');
    expect(head.status).toBe(200);
    expect(head.headers.get('x-total-count')).toBe('1');
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = (await send('GET', '/maintenance')).headers.get('etag') as string;
    const head = await send('HEAD', '/maintenance', undefined, { 'if-none-match': etag });
    expect(head.status).toBe(304);
    expect(await head.text()).toBe('');
  });

  it.each(['?bogus=1', '?limit=0', '?order=sideways', '?state=x'])(
    'answers 400 like GET with no body for %s',
    async (query) => {
      const get = await send('GET', `/maintenance${query}`);
      const head = await send('HEAD', `/maintenance${query}`);
      expect(get.status).toBe(400);
      expect(head.status).toBe(400);
      expect(await head.text()).toBe('');
      for (const name of errorHeaderNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
    },
  );
});
