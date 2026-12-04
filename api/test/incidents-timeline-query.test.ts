import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let id: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2030-05-06T07:08:09.000Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  id = ((await (await send('POST', '/incidents', { service_id: 1, title: 'db down', severity: 'SEV1' })).json()) as { id: number }).id;
});

describe('GET /incidents/:id/timeline query parameters', () => {
  it('returns the entries with no query', async () => {
    const res = await send('GET', `/incidents/${id}/timeline`);
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  it('rejects an unknown parameter, naming it', async () => {
    const res = await send('GET', `/incidents/${id}/timeline?foo=bar`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('foo');
  });

  it('names every unknown parameter, and rejects empty and repeated keys', async () => {
    const both = await send('GET', `/incidents/${id}/timeline?foo=1&bar=2`);
    expect(both.status).toBe(400);
    const text = JSON.stringify(((await both.json()) as { issues: unknown[] }).issues);
    expect(text).toContain('foo');
    expect(text).toContain('bar');
    expect((await send('GET', `/incidents/${id}/timeline?foo=1&foo=2`)).status).toBe(400);
    expect((await send('GET', `/incidents/${id}/timeline?x=`)).status).toBe(400);
  });

  describe('limit', () => {
    type Entry = { id: number };
    const get = async (q: string) => send('GET', `/incidents/${id}/timeline${q}`);
    const issuesOf = async (res: Response) => JSON.stringify(((await res.json()) as { issues: unknown[] }).issues);
    let all: Entry[];
    beforeEach(async () => {
      for (const body of ['a', 'b', 'c']) await send('POST', `/incidents/${id}/timeline`, { body });
      all = (await (await get('')).json()) as Entry[];
      expect(all.length).toBeGreaterThanOrEqual(3);
    });

    it('limit=1 returns the first entry', async () => {
      const res = await get('?limit=1');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(all.slice(0, 1));
    });

    it('limit=2 caps the list to the oldest two', async () => {
      expect(await (await get('?limit=2')).json()).toEqual(all.slice(0, 2));
    });

    it('limit=100 returns everything when fewer exist', async () => {
      const res = await get('?limit=100');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(all);
    });

    it('limit=100 returns exactly 100 of 101 entries', async () => {
      for (let i = 0; i < 101; i++) await send('POST', `/incidents/${id}/timeline`, { body: `n${i}` });
      expect(((await (await get('?limit=100')).json()) as Entry[]).length).toBe(100);
    });

    it.each(['0', '101'])('limit=%s is a 400 naming the bounds', async (v) => {
      const res = await get(`?limit=${v}`);
      expect(res.status).toBe(400);
      const text = await issuesOf(res);
      expect(text).toContain('1 and 100');
    });

    it.each(['abc', '', '1.5', '-1', ' 5', '1e1', '0x10', '1&limit=2'])('limit=%s is a 400', async (v) => {
      const res = await get(`?limit=${v}`);
      expect(res.status).toBe(400);
      expect(await issuesOf(res)).toContain('between 1 and 100');
    });

    it('still names an unknown key beside limit', async () => {
      const res = await get('?limit=1&foo=1');
      expect(res.status).toBe(400);
      expect(await issuesOf(res)).toContain('foo');
    });

    it('answers 404 before checking limit', async () => {
      expect((await send('GET', '/incidents/999/timeline?limit=0')).status).toBe(404);
    });
  });

  it('answers 404 before checking the query', async () => {
    const res = await send('GET', '/incidents/999/timeline?foo=1');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident 999 not found' });
  });

  it('leaves POST untouched', async () => {
    const res = await send('POST', `/incidents/${id}/timeline?foo=1`, { body: 'hello' });
    expect(res.status).toBe(201);
  });
});
