import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let now: Date;
let app: Hono;

const json = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const setRotation = (rotation_start: string) =>
  json('POST', '/oncall/t/rotation', { people: ['ann', 'bob'], rotation_start });
const expectHeaders = (res: Response) => {
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('cache-control')).toBe('no-store');
};

beforeEach(async () => {
  now = new Date('2026-06-02T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => now });
  await json('POST', '/services', { name: 'a', owner_team: 't' });
  await setRotation('2026-06-01');
});

describe('GET /oncall nosniff', () => {
  it('sets X-Content-Type-Options on 200', async () => {
    const res = await app.request('/oncall');
    expect(res.status).toBe(200);
    expectHeaders(res);
  });

  it('sets it on an empty list', async () => {
    app = createApp(openDb(':memory:'), { now: () => now });
    const res = await app.request('/oncall');
    expect(await res.json()).toEqual([]);
    expectHeaders(res);
  });

  it('sets it on 304', async () => {
    const etag = (await app.request('/oncall')).headers.get('etag') as string;
    const res = await app.request('/oncall', { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expectHeaders(res);
  });
});

describe.each(['/oncall/t', '/oncall/t/next'])('GET %s nosniff', (path) => {
  it('sets X-Content-Type-Options on 200', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expectHeaders(res);
  });

  it('sets it on 404 for an unknown team', async () => {
    const res = await app.request(path.replace('/t', '/unknown'));
    expect(res.status).toBe(404);
    expectHeaders(res);
  });

  it('sets it on 404 when the rotation has not started', async () => {
    await setRotation('2026-07-01');
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'rotation has not started' });
    expectHeaders(res);
  });
});

describe('oncall write routes', () => {
  it('do not send X-Content-Type-Options', async () => {
    const post = await setRotation('2026-06-01');
    expect(post.status).toBe(200);
    expect(post.headers.get('x-content-type-options')).toBeNull();
    const del = await app.request('/oncall/t/rotation', { method: 'DELETE' });
    expect(del.status).toBe(204);
    expect(del.headers.get('x-content-type-options')).toBeNull();
  });
});
