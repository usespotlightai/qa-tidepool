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
const headerNames = ['etag', 'x-total-count', 'cache-control', 'content-type', 'x-content-type-options'];

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' });
});

describe('HEAD /action-items', () => {
  it('answers 200 with the same headers as GET and no body', async () => {
    const get = await send('GET', '/action-items');
    const head = await send('HEAD', '/action-items');
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const name of headerNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
    expect(head.headers.get('x-total-count')).toBe('1');
    expect(head.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = (await send('GET', '/action-items')).headers.get('etag') as string;
    const head = await send('HEAD', '/action-items', undefined, { 'if-none-match': etag });
    expect(head.status).toBe(304);
    expect(await head.text()).toBe('');
  });

  it.each(['?limit=0', '?bogus=1'])('answers 400 like GET with no body for %s', async (qs) => {
    const get = await send('GET', `/action-items${qs}`);
    const head = await send('HEAD', `/action-items${qs}`);
    expect(get.status).toBe(400);
    expect(head.status).toBe(400);
    expect(await head.text()).toBe('');
    for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
      expect(head.headers.get(name)).toBe(get.headers.get(name));
    }
  });
});
