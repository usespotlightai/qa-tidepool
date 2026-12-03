import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

describe('GET /healthz', () => {
  it('returns ok when the database answers', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', db: 'ok' });
  });

  it('returns 503 with db down when the query throws', async () => {
    const db = openDb(':memory:');
    const app = createApp(db);
    db.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await app.request('/healthz');
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', db: 'down' });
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
});

describe('HEAD /healthz/ping', () => {
  it('answers 200 with no body', async () => {
    const app = createApp(openDb(':memory:'));
    const res = await app.request('/healthz/ping', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/plain/);
    expect(await res.text()).toBe('');
  });
});
