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

describe('GET /slo order', () => {
  it('defaults to name order', async () => {
    expect(await names('/slo')).toEqual(['alpha', 'mid', 'zeta']);
  });

  it('order=asc returns creation order', async () => {
    expect(await names('/slo?order=asc')).toEqual(['zeta', 'alpha', 'mid']);
  });

  it('order=desc returns reverse creation order', async () => {
    expect(await names('/slo?order=desc')).toEqual(['mid', 'alpha', 'zeta']);
  });

  it('applies limit after order and keeps the full total', async () => {
    const res = await send('GET', '/slo?order=desc&limit=2');
    expect(((await res.json()) as { service_name: string }[]).map((r) => r.service_name)).toEqual(['mid', 'alpha']);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it.each(['up', 'ASC', ''])('rejects order=%s with 400', async (v) => {
    const res = await send('GET', `/slo?order=${v}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('ETag')).toBeNull();
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });
});
