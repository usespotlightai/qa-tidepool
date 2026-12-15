import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { version } from '../src/version.js';

describe('GET /healthz', () => {
  it('returns ok when the database answers', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', db: 'ok', version });
  });

  it('sends Cache-Control: no-store on 200', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends Cache-Control: no-store on 503, GET and HEAD', async () => {
    const db = openDb(':memory:');
    const app = createApp(db);
    db.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const method of ['GET', 'HEAD']) {
      const res = await app.request('/healthz', { method });
      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    spy.mockRestore();
  });

  it('stays exempt from the rate limit and keeps no-store', async () => {
    const app = createApp(openDb(':memory:'), { rateLimit: { max: 1, windowMs: 60000 } });
    for (let i = 0; i < 3; i++) {
      const res = await app.request('/healthz');
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await app.request('/healthz/ping')).status).toBe(200);
    }
  });

  it('returns 503 with db down when the query throws', async () => {
    const db = openDb(':memory:');
    const app = createApp(db);
    db.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await app.request('/healthz');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', db: 'down', version });
  });

  it('answers HEAD with 503 and no body when the query throws', async () => {
    const db = openDb(':memory:');
    const app = createApp(db);
    db.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await app.request('/healthz', { method: 'HEAD' });
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('');
  });

  it('includes the version from api/package.json', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz');
    const body = await res.json() as { version: string };
    expect(body.version).toBe('0.1.0');
  });
});

describe('GET /healthz/ping', () => {
  it('answers pong with Cache-Control: no-store', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz/ping');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('pong');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('HEAD /healthz/ping', () => {
  it('answers 200 with no body', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz/ping', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/plain/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('');
  });
});
