import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'));
});

describe('GET /oncall/:team Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const set = await app.request('/oncall/pay/rotation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ people: ['a'], rotation_start: '2020-01-01' }),
    });
    expect(set.status).toBe(200);
    const res = await app.request('/oncall/pay');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404', async () => {
    const res = await app.request('/oncall/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
