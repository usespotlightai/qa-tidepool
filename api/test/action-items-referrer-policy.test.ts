import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = () => new Date('2026-01-01T00:00:00Z');
const app = createApp(openDb(':memory:'), { now });

describe('GET /action-items referrer-policy', () => {
  it('sets Referrer-Policy on the list', async () => {
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sets it on a validation 400 too', async () => {
    const res = await app.request('/action-items?status=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sets it on HEAD', async () => {
    const res = await app.request('/action-items', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sets it on 304 via If-None-Match', async () => {
    const getRes = await app.request('/action-items');
    expect(getRes.status).toBe(200);
    const etag = getRes.headers.get('etag');
    expect(etag).not.toBeNull();

    const notModRes = await app.request('/action-items', {
      headers: { 'if-none-match': etag! },
    });
    expect(notModRes.status).toBe(304);
    expect(notModRes.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('does not set it on /action-items/summary', async () => {
    const res = await app.request('/action-items/summary');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBeNull();
  });
});
