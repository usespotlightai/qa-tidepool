import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HTTPException } from 'hono/http-exception';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

describe('route registration', () => {
  it('registers the same routes in the same order', () => {
    const app = createApp(openDb(':memory:'), { rateLimit: { max: 5, windowMs: 1000 } });
    const actual = app.routes.map((r) => `${r.method} ${r.path}`);
    const expected = JSON.parse(readFileSync(new URL('./fixtures/route-order.json', import.meta.url), 'utf8'));
    expect(actual).toEqual(expected);
  });

  it('keeps the rate limit in front of routes and /healthz exempt', async () => {
    const app = createApp(openDb(':memory:'), { rateLimit: { max: 1, windowMs: 60000 } });
    const h = { 'x-forwarded-for': '9.9.9.9' };
    expect((await app.request('/incidents', { headers: h })).status).toBe(200);
    const limited = await app.request('/incidents', { headers: h });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    for (let i = 0; i < 3; i++) expect((await app.request('/healthz', { headers: h })).status).toBe(200);
  });

  it('keeps the error format', async () => {
    const app = createApp(openDb(':memory:'));
    app.get('/boom', () => {
      throw new HTTPException(418, { message: 'teapot' });
    });
    const nf = await app.request('/nope');
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ error: 'not found' });
    const res = await app.request('/boom');
    expect(res.status).toBe(418);
    expect(await res.json()).toEqual({ error: 'teapot' });
  });
});
