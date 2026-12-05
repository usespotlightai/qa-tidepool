import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = () => new Date('2026-01-01T00:00:00Z');
const app = createApp(openDb(':memory:'), { now });

describe('GET /postmortems Content-Language', () => {
  it('sets Content-Language: en on the 200', async () => {
    const res = await app.request('/postmortems');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sets it on 304 via If-None-Match', async () => {
    const getRes = await app.request('/postmortems');
    const etag = getRes.headers.get('etag');
    expect(etag).not.toBeNull();
    const res = await app.request('/postmortems', { headers: { 'if-none-match': etag! } });
    expect(res.status).toBe(304);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('is absent on a validation 400', async () => {
    const res = await app.request('/postmortems?order=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('is absent on /postmortems/:id 404', async () => {
    const res = await app.request('/postmortems/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-language')).toBeNull();
  });
});
