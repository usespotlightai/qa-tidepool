import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });

describe('GET /action-items Content-Language', () => {
  it('sets Content-Language: en on the 200', async () => {
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sets it on the 304', async () => {
    const etag = (await app.request('/action-items')).headers.get('etag') as string;
    const res = await app.request('/action-items', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('sets it on HEAD', async () => {
    const res = await app.request('/action-items', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('en');
  });

  it('does not set it on a validation 400', async () => {
    const res = await app.request('/action-items?status=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('content-language')).toBeNull();
  });

  it('does not set it on /action-items/summary', async () => {
    const res = await app.request('/action-items/summary');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBeNull();
  });
});
