import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

describe('GET /slo Cache-Control', () => {
  it('is no-store on a 200', async () => {
    const res = await app.request('/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a validation 400', async () => {
    const res = await app.request('/slo?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
