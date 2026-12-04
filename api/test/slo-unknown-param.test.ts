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

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'platform' });
});

describe('GET /slo unknown query parameters', () => {
  it('accepts a known parameter', async () => {
    const res = await send('GET', '/slo?limit=1');
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
  });

  it('rejects an unknown parameter with 400 naming it', async () => {
    const res = await send('GET', '/slo?bogus=1');
    expect(res.status).toBe(400);
    expect(res.headers.get('ETag')).toBeNull();
    const body = (await res.json()) as { error: string; issues: { code: string; keys?: string[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    const issue = body.issues.find((i) => i.code === 'unrecognized_keys');
    expect(issue?.keys).toContain('bogus');
    expect(issue?.message).toContain('bogus');
  });

  it('rejects an unknown parameter alongside a known one', async () => {
    expect((await send('GET', '/slo?limit=1&bogus=1')).status).toBe(400);
  });
});
