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

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'platform' });
});

describe('GET /slo repeated query parameter', () => {
  it('accepts a single parameter', async () => {
    const res = await send('GET', '/slo?limit=1');
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
  });

  it.each([
    ['limit', 'limit=1&limit=2'],
    ['order', 'order=asc&order=desc'],
    ['offset', 'offset=1&offset=1'],
    ['foo', 'foo=1&foo=2'],
  ])('rejects repeated %s with 400 naming it', async (name, qs) => {
    const res = await send('GET', `/slo?${qs}`, undefined, { 'x-request-id': 'req-1' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(body.issues[0]!.path).toEqual([name]);
    expect(body.issues[0]!.message).toContain('must not be repeated');
    expect(res.headers.get('ETag')).toBeNull();
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects a repeated parameter on HEAD too', async () => {
    const res = await send('HEAD', '/slo?limit=1&limit=2');
    expect(res.status).toBe(400);
  });
});
