import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = () => new Date('2026-01-01T00:00:00Z');
const app = createApp(openDb(':memory:'), { now });

describe('GET /slo referrer-policy', () => {
  it('sets Referrer-Policy on the list', async () => {
    const res = await app.request('/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sets it on a validation 400 too', async () => {
    const res = await app.request('/slo?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('does not set it on /services/:id/slo', async () => {
    const res = await app.request('/services/1/slo');
    expect(res.headers.get('referrer-policy')).toBeNull();
  });
});
