import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

describe('GET /health', () => {
  it('returns ok, status and the package version', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/health');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'ok', version: pkg.version });
    expect(pkg.version).toBe('0.1.0');
  });

  it('sends no-store cache control header', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/health');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store cache control header on HEAD request', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/health', { method: 'HEAD' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
