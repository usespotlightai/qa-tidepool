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

describe('GET /teams/:team/channels X-Content-Type-Options', () => {
  it('sends nosniff on the list', async () => {
    const res = await app.request('/teams/platform/channels');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a filtered list', async () => {
    const res = await app.request('/teams/platform/channels?kind=email');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on an unknown team 404', async () => {
    const res = await app.request('/teams/nope/channels?kind=email');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a 304', async () => {
    const first = await app.request('/teams/platform/channels');
    const res = await app.request('/teams/platform/channels', {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a validation error', async () => {
    const res = await app.request('/teams/platform/channels?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('GET /teams/:team/channels/:channelId X-Content-Type-Options', () => {
  it('sends nosniff on a 200', async () => {
    const created = await app.request('/teams/platform/channels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'email', address: 'oncall@example.com' }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const res = await app.request(`/teams/platform/channels/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a missing channel 404', async () => {
    const res = await app.request('/teams/platform/channels/999');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends nosniff on a non-numeric id 404', async () => {
    const res = await app.request('/teams/platform/channels/abc');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
