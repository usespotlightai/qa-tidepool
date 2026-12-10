import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
const etagOf = async (qs = '') => (await get(`/services${qs}`)).headers.get('etag') as string;
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  await json('POST', '/services', { name: 'Beta', owner_team: 't1' });
  await json('POST', '/services', { name: 'alpha', owner_team: 't2' });
});

describe('GET /services ETag', () => {
  it('sends a stable weak ETag on 200', async () => {
    const res = await get('/services');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
  });

  it('answers a matching If-None-Match with an empty 304 that keeps Referrer-Policy', async () => {
    const etag = await etagOf();
    const res = await get('/services', { 'If-None-Match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('matches weak and strong forms, lists and *', async () => {
    const etag = await etagOf();
    for (const h of [etag.slice(2), `"nope", ${etag}`, '*']) {
      expect((await get('/services', { 'If-None-Match': h })).status).toBe(304);
    }
  });

  it('answers 200 for a non-matching tag', async () => {
    expect((await get('/services', { 'If-None-Match': 'W/"other"' })).status).toBe(200);
  });

  it('changes after create, patch and archive', async () => {
    const seen = [await etagOf()];
    const created = await (await json('POST', '/services', { name: 'gamma', owner_team: 't1' })).json();
    seen.push(await etagOf());
    await json('PATCH', `/services/${created.id}`, { priority: 2 });
    seen.push(await etagOf());
    expect(new Set(seen).size).toBe(3);
    const before = await etagOf('?archived=true');
    await json('POST', `/services/${created.id}/archive`);
    expect(await etagOf('?archived=true')).not.toBe(before);
  });

  it('gives each query variant its own ETag', async () => {
    const tags = [await etagOf(), await etagOf('?q=alp'), await etagOf('?sort=name'), await etagOf('?team=t1')];
    expect(new Set(tags).size).toBe(4);
    expect((await get('/services?q=alp', { 'If-None-Match': tags[0]! })).status).toBe(200);
  });

  it('sends no ETag or 304 on a 400', async () => {
    const res = await get('/services?sort=bad', { 'If-None-Match': '*' });
    expect(res.status).toBe(400);
    expect(res.headers.get('etag')).toBeNull();
  });
});
