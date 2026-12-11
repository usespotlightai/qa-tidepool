import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

describe('GET /teams/:team/channels Referrer-Policy', () => {
  it('sends no-referrer on the list', async () => {
    const res = await app.request('/teams/platform/channels');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sends no-referrer on a filtered list', async () => {
    const res = await app.request('/teams/platform/channels?kind=email');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sends no-referrer on a team with no channels', async () => {
    const res = await app.request('/teams/nope/channels?kind=email');
    expect(res.status).toBe(404);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sends no-referrer on a 304', async () => {
    const first = await app.request('/teams/platform/channels');
    const res = await app.request('/teams/platform/channels', {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sends no-referrer on a validation error', async () => {
    const res = await app.request('/teams/platform/channels?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sends no-referrer on a repeated query key', async () => {
    const res = await app.request('/teams/platform/channels?kind=email&kind=email');
    expect(res.status).toBe(400);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });
});
