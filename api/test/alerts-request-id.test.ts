import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

const list = (headers: Record<string, string> = {}, path = `/services/${sid}/alerts`) => app.request(path, { headers });
// Request headers that must not come back as X-Request-Id: an invalid id, and none at all.
const notEchoed: Record<string, string>[] = [{ 'x-request-id': 'ab\x7fcd' }, {}];

// Built once: every test only reads. The alert list stays empty, since the header does not depend on the body.
beforeAll(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const res = await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'platform' }),
  });
  sid = ((await res.json()) as { id: number }).id;
});

describe('GET /services/:id/alerts X-Request-Id', () => {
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

  it.each([['empty', ''], ['DEL', 'ab\x7fcd'], ['non-ASCII', 'café']])('does not echo %s', async (_n, id) => {
    const res = await list({ 'x-request-id': id });
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag, 'x-request-id': 'r1' });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('r1');
  });

  it('sends none on a 304 without the header', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on a 400', async () => {
    const res = await list({ 'x-request-id': 'r2' }, `/services/${sid}/alerts?order=bad`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('r2');
  });

  it('sends none on a 400 with an invalid id or none', async () => {
    for (const headers of notEchoed) {
      const res = await list(headers, `/services/${sid}/alerts?order=bad`);
      expect(res.status).toBe(400);
      expect(res.headers.has('x-request-id')).toBe(false);
    }
  });

  it('echoes on an unknown service', async () => {
    const res = await list({ 'x-request-id': 'r3' }, '/services/999/alerts');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-request-id')).toBe('r3');
  });

  it('sends none on a 404 with an invalid id or none', async () => {
    for (const headers of notEchoed) {
      const res = await list(headers, '/services/999/alerts');
      expect(res.status).toBe(404);
      expect(res.headers.has('x-request-id')).toBe(false);
    }
  });
});
