import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = () => new Date('2026-01-01T00:00:00Z');
const app = createApp(openDb(':memory:'), { now });

describe('GET /postmortems X-Frame-Options', () => {
  it('sets X-Frame-Options on the list', async () => {
    const res = await app.request('/postmortems');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('sets it on a validation 400 too', async () => {
    const res = await app.request('/postmortems?order=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('sets it on 304 via If-None-Match', async () => {
    const getRes = await app.request('/postmortems');
    expect(getRes.status).toBe(200);
    const etag = getRes.headers.get('etag');
    expect(etag).not.toBeNull();

    const notModRes = await app.request('/postmortems', {
      headers: { 'if-none-match': etag! },
    });
    expect(notModRes.status).toBe(304);
    expect(notModRes.headers.get('x-frame-options')).toBe('DENY');
  });

  it('does not set it on /postmortems/:id', async () => {
    const res = await app.request('/postmortems/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-frame-options')).toBeNull();
  });
});
