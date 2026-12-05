import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
});

describe('GET /action-items Vary', () => {
  it('sends Vary: Accept-Encoding on 200', async () => {
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on 304', async () => {
    const etag = (await app.request('/action-items')).headers.get('etag') as string;
    const res = await app.request('/action-items', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on a validation error', async () => {
    const res = await app.request('/action-items?bogus=1');
    expect(res.status).toBe(400);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });
});
