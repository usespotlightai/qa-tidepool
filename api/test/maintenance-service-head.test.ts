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
const headerNames = ['etag', 'x-total-count', 'cache-control', 'content-type', 'x-content-type-options'];
const errorHeaderNames = ['content-type', 'cache-control', 'x-content-type-options'];

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  await send('POST', `/services/${svc}/maintenance`, {
    title: 'upgrade',
    starts_at: '2026-06-16T02:00:00Z',
    ends_at: '2026-06-16T03:00:00Z',
  });
});

describe('HEAD /services/:id/maintenance', () => {
  it('answers 200 with the same headers as GET and no body', async () => {
    const get = await send('GET', `/services/${svc}/maintenance`);
    const head = await send('HEAD', `/services/${svc}/maintenance`);
    expect(get.status).toBe(200);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const name of headerNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
    expect(head.headers.get('x-total-count')).toBe('1');
    expect(head.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = (await send('GET', `/services/${svc}/maintenance`)).headers.get('etag') as string;
    const head = await send('HEAD', `/services/${svc}/maintenance`, undefined, { 'if-none-match': etag });
    expect(head.status).toBe(304);
    expect(await head.text()).toBe('');
  });

  it.each(['/services/999/maintenance', '/services/abc/maintenance'])('answers 404 like GET with no body for %s', async (path) => {
    const get = await send('GET', path);
    const head = await send('HEAD', path);
    expect(get.status).toBe(404);
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
    for (const name of errorHeaderNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
  });

  it.each([
    [`/services/SVC/maintenance?bogus=1`],
    [`/services/SVC/maintenance?order=sideways`],
    [`/services/999/maintenance?bogus=1`],
  ])('answers 400 like GET with no body for %s', async (tpl) => {
    const path = tpl.replace('SVC', String(svc));
    const get = await send('GET', path);
    const head = await send('HEAD', path);
    expect(get.status).toBe(400);
    expect(head.status).toBe(400);
    expect(await head.text()).toBe('');
    for (const name of errorHeaderNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
  });
});
