import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });

describe('GET /maintenance Content-Language', () => {
  it('sets Content-Language: en on the 200', async () => {
    const res = await app.request('/maintenance');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sets it on the 304', async () => {
    const etag = (await app.request('/maintenance')).headers.get('etag') as string;
    const res = await app.request('/maintenance', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('does not set it on a validation 400', async () => {
    const res = await app.request('/maintenance?limit=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('does not set it on /maintenance/overlaps', async () => {
    const res = await app.request('/maintenance/overlaps?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBeNull();
  });
});
