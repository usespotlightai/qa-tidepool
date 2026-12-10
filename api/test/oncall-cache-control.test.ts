import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  await app.request('/services', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'svc-pay', owner_team: 'pay' }),
  });
});

describe('GET /oncall/:team Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const set = await app.request('/oncall/pay/rotation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ people: ['a'], rotation_start: '2020-01-01' }),
    });
    expect(set.status).toBe(200);
    const res = await app.request('/oncall/pay');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404', async () => {
    const res = await app.request('/oncall/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /oncall Cache-Control', () => {
  it('sends no-store on a 200 with no rotations', async () => {
    const res = await app.request('/oncall');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 200 with a rotation', async () => {
    await app.request('/oncall/pay/rotation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ people: ['a'], rotation_start: '2020-01-01' }),
    });
    const res = await app.request('/oncall');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  // The list route has no 4xx path and forcing a 500 needs a throwing db stub; noStore runs before
  // next(), so it is also set on onError responses (see http.ts).
});

describe('GET /oncall/:team/next Cache-Control', () => {
  const setRotation = (rotation_start: string) =>
    app.request('/oncall/pay/rotation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ people: ['a'], rotation_start }),
    });

  it('sends no-store on a 200', async () => {
    await setRotation('2020-01-01');
    const res = await app.request('/oncall/pay/next');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 for an unknown team', async () => {
    const res = await app.request('/oncall/nope/next');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 404 when the rotation has not started', async () => {
    await setRotation('2999-01-01');
    const res = await app.request('/oncall/pay/next');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
