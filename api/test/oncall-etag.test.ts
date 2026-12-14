import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let now: Date;
let app: Hono;

const get = (headers: Record<string, string> = {}) => app.request('/oncall', { headers });
const json = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const setRotation = (people: string[]) => json('POST', '/oncall/t/rotation', { people, rotation_start: '2026-06-01' });
const etagOf = async () => (await get()).headers.get('etag') as string;

beforeEach(async () => {
  now = new Date('2026-06-02T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => now });
  await json('POST', '/services', { name: 'a', owner_team: 't' });
  await setRotation(['ann', 'bob']);
});

describe('GET /oncall ETag', () => {
  it('sends a stable weak ETag on 200 with no-store', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(await etagOf()).toBe(res.headers.get('etag'));
    expect(((await res.json()) as unknown[]).length).toBe(1);
  });

  it('sends an ETag for an empty list', async () => {
    app = createApp(openDb(':memory:'), { now: () => now });
    const res = await get();
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+"$/);
  });

  it('answers a matching If-None-Match with an empty 304 keeping the headers', async () => {
    const etag = await etagOf();
    const res = await get({ 'If-None-Match': etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('matches strong variants, lists and *', async () => {
    const etag = await etagOf();
    for (const h of [etag.slice(2), `"x", ${etag}`, '*']) {
      expect((await get({ 'If-None-Match': h })).status).toBe(304);
    }
  });

  it('answers a non-matching tag with a full 200', async () => {
    const res = await get({ 'If-None-Match': 'W/"nope"' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(1);
  });

  it('changes the ETag when the shift rolls over or the rotation changes', async () => {
    const e1 = await etagOf();
    now = new Date('2026-06-09T12:00:00Z');
    const e2 = await etagOf();
    expect(e2).not.toBe(e1);
    expect((await get({ 'If-None-Match': e1 })).status).toBe(200);
    await setRotation(['cat', 'dan']);
    const e3 = await etagOf();
    expect(e3).not.toBe(e2);
    expect((await get({ 'If-None-Match': e2 })).status).toBe(200);
  });
});
