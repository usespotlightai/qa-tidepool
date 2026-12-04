import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });

describe('GET /action-items nosniff', () => {
  it('sets X-Content-Type-Options on the list', async () => {
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on a validation 400 too', async () => {
    const res = await app.request('/action-items?status=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on /action-items/summary', async () => {
    const res = await app.request('/action-items/summary');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on /action-items/summary?by=owner', async () => {
    const res = await app.request('/action-items/summary?by=owner');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sets it on a summary validation 400', async () => {
    const res = await app.request('/action-items/summary?by=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
