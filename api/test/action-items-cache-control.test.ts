import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
});

describe('GET /action-items Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on an unknown query parameter', async () => {
    const res = await app.request('/action-items?bogus=1');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on an invalid limit', async () => {
    const res = await app.request('/action-items?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
