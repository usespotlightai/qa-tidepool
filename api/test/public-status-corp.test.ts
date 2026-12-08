import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

describe('GET /public/status Cross-Origin-Resource-Policy', () => {
  it('sends same-origin and keeps no-store on 200', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/public/status');
    expect(res.status).toBe(200);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
