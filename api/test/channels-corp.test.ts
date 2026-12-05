import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;
const path = '/teams/platform/channels';

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

describe('GET /teams/:team/channels Cross-Origin-Resource-Policy', () => {
  it('sends same-origin on 200', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on 304', async () => {
    const etag = (await app.request(path)).headers.get('etag') as string;
    const res = await app.request(path, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on 400', async () => {
    const res = await app.request(`${path}?limit=0`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });
});
