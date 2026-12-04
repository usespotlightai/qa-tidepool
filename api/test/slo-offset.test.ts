import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const names = async (path: string) =>
  ((await (await send('GET', path)).json()) as { service_name: string }[]).map((r) => r.service_name);

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  for (const name of ['zeta', 'alpha', 'mid']) {
    await send('POST', '/services', { name, owner_team: 'platform' });
  }
});

describe('GET /slo offset', () => {
  it('offset=0 equals no offset', async () => {
    expect(await names('/slo?offset=0')).toEqual(await names('/slo'));
  });

  it('offset=1 skips the first service in name order', async () => {
    expect(await names('/slo?offset=1')).toEqual(['mid', 'zeta']);
  });

  it('applies after order', async () => {
    expect(await names('/slo?offset=1&order=asc')).toEqual(['alpha', 'mid']);
    expect(await names('/slo?offset=1&order=desc')).toEqual(['alpha', 'zeta']);
  });

  it('applies before limit and keeps the full total', async () => {
    const res = await send('GET', '/slo?offset=1&limit=1');
    expect(((await res.json()) as { service_name: string }[]).map((r) => r.service_name)).toEqual(['mid']);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('offset=10000 returns an empty list with the total', async () => {
    const res = await send('GET', '/slo?offset=10000');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it.each(['10001', '-1', 'abc', '1.5'])('rejects offset=%s with 400 ', async (v) => {
    const res = await send('GET', `/slo?offset=${v}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('ETag')).toBeNull();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { error: string; detail?: string; issues?: { message: string }[] };
    expect(body.error).toBe('invalid request');
    // A non-numeric value fails zod's number check first, as limit does; numeric ones name the bounds.
    if (v !== 'abc') expect(JSON.stringify(body)).toContain('offset must be between 0 and 10000');
  });
});
