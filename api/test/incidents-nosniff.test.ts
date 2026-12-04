import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

describe('GET /incidents X-Content-Type-Options', () => {
  it('sends nosniff on the bare list', async () => {
    const res = await app.request('/incidents');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a paged list', async () => {
    const res = await app.request('/incidents?paged=true&limit=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a validation error', async () => {
    const res = await app.request('/incidents?paged=true&limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
