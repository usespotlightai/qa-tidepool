import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const errorHeaderNames = ['content-type', 'cache-control', 'x-content-type-options'];
const headerNames = ['etag', 'x-total-count', 'cache-control', 'content-type', 'x-content-type-options'];

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' });
});

describe('HEAD /postmortems/:id/action-items', () => {
  it('answers 200 with the same headers as GET and no body', async () => {
    const get = await send('GET', `/postmortems/${pm}/action-items`);
    const head = await send('HEAD', `/postmortems/${pm}/action-items`);
    expect(get.status).toBe(200);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const name of headerNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
    expect(head.headers.get('x-total-count')).toBe('1');
    expect(head.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = (await send('GET', `/postmortems/${pm}/action-items`)).headers.get('etag') as string;
    const head = await send('HEAD', `/postmortems/${pm}/action-items`, undefined, { 'if-none-match': etag });
    expect(head.status).toBe(304);
    expect(await head.text()).toBe('');
  });

  it.each(['/postmortems/999/action-items', '/postmortems/abc/action-items'])('answers 404 like GET with no body for %s', async (path) => {
    const get = await send('GET', path);
    const head = await send('HEAD', path);
    expect(get.status).toBe(404);
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
    for (const name of errorHeaderNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
  });

  it.each(['?bogus=1', '?limit=0'])('answers 400 like GET with no body for %s', async (qs) => {
    const get = await send('GET', `/postmortems/${pm}/action-items${qs}`);
    const head = await send('HEAD', `/postmortems/${pm}/action-items${qs}`);
    expect(get.status).toBe(400);
    expect(head.status).toBe(400);
    expect(await head.text()).toBe('');
    for (const name of errorHeaderNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
  });

  it.each([
    ['200', ''],
    ['404', ''],
    ['400', '?bogus=1'],
  ])('echoes X-Request-Id on HEAD for %s', async (status, suffix) => {
    const path = status === '404' ? '/postmortems/999/action-items' : `/postmortems/${pm}/action-items${suffix}`;
    const head = await send('HEAD', path, undefined, { 'x-request-id': 'req-abc 123' });
    expect(String(head.status)).toBe(status);
    expect(head.headers.get('x-request-id')).toBe('req-abc 123');
  });
});
