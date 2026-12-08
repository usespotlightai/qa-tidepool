import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });
const CORP = 'cross-origin-resource-policy';

describe('GET /action-items Cross-Origin-Resource-Policy', () => {
  it('sets same-origin on the 200', async () => {
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sets it on the 304', async () => {
    const etag = (await app.request('/action-items')).headers.get('etag') as string;
    const res = await app.request('/action-items', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sets it on a validation 400', async () => {
    const res = await app.request('/action-items?status=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sets it on the summary 200', async () => {
    const res = await app.request('/action-items/summary');
    expect(res.status).toBe(200);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sets it on the summary 200 with by=owner', async () => {
    const res = await app.request('/action-items/summary?by=owner');
    expect(res.status).toBe(200);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });

  it('sets it on a summary validation 400', async () => {
    const res = await app.request('/action-items/summary?by=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get(CORP)).toBe('same-origin');
  });
});
