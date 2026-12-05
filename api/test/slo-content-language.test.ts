import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'checkout', owner_team: 'platform' }),
  });
});

describe('GET /slo Content-Language', () => {
  it('sets Content-Language: en on the 200', async () => {
    const res = await app.request('/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sets it on the 304', async () => {
    const etag = (await app.request('/slo')).headers.get('etag') as string;
    const res = await app.request('/slo', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sets it on HEAD', async () => {
    const res = await app.request('/slo', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('does not set it on a validation 400', async () => {
    const res = await app.request('/slo?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('does not set it on /services/:id/slo', async () => {
    const res = await app.request('/services/1/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBeNull();
  });
});
