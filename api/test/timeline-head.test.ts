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
const headerNames = [
  'etag',
  'x-total-count',
  'cache-control',
  'content-type',
  'x-content-type-options',
  'vary',
  'content-language',
];

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/timeline`, { author: 'ann@example.io', body: 'note' });
});

describe('HEAD /incidents/:id/timeline', () => {
  it.each(['', '?limit=1&order=desc'])('answers 200 with the same headers as GET and no body for "%s"', async (qs) => {
    const get = await send('GET', `/incidents/${inc}/timeline${qs}`);
    const head = await send('HEAD', `/incidents/${inc}/timeline${qs}`);
    expect(get.status).toBe(200);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const name of headerNames) expect(head.headers.get(name)).toBe(get.headers.get(name));
    expect(head.headers.get('x-total-count')).toBe('1');
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const etag = (await send('GET', `/incidents/${inc}/timeline`)).headers.get('etag') as string;
    const head = await send('HEAD', `/incidents/${inc}/timeline`, undefined, { 'if-none-match': etag });
    expect(head.status).toBe(304);
    expect(await head.text()).toBe('');
  });

  it.each(['/incidents/9999/timeline', '/incidents/abc/timeline', '/incidents/9999/timeline?limit=0'])(
    'answers 404 like GET with no body for %s',
    async (path) => {
      const get = await send('GET', path);
      const head = await send('HEAD', path);
      expect(get.status).toBe(404);
      expect(head.status).toBe(404);
      expect(await head.text()).toBe('');
      for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
        expect(head.headers.get(name)).toBe(get.headers.get(name));
      }
    },
  );

  it('answers 400 like GET with no body for a bad query', async () => {
    const path = `/incidents/${inc}/timeline?limit=0`;
    const get = await send('GET', path);
    const head = await send('HEAD', path);
    expect(get.status).toBe(400);
    expect(head.status).toBe(400);
    expect(await head.text()).toBe('');
    for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
      expect(head.headers.get(name)).toBe(get.headers.get(name));
    }
  });
});
