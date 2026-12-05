import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

describe('GET /incidents Referrer-Policy', () => {
  it('sets Referrer-Policy: no-referrer on the list', async () => {
    const res = await app.request('/incidents');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sets it on a validation 400 too', async () => {
    const res = await app.request('/incidents?paged=true&limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('does not set it on GET /incidents/:id', async () => {
    const res = await app.request('/incidents/1');
    expect(res.headers.get('referrer-policy')).toBeNull();
  });
});
