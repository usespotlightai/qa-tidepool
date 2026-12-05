import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });

describe('GET /slo X-Frame-Options', () => {
  it('sets X-Frame-Options: DENY on the list', async () => {
    const res = await app.request('/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('sets it on a validation 400 too', async () => {
    const res = await app.request('/slo?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('sets it on a 304', async () => {
    const first = await app.request('/slo');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const res = await app.request('/slo', { headers: { 'if-none-match': etag! } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });
});
