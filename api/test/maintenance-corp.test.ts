import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
});

describe('GET /maintenance Cross-Origin-Resource-Policy', () => {
  it('sends same-origin on a 200', async () => {
    const res = await app.request('/maintenance');
    expect(res.status).toBe(200);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on a 304', async () => {
    const first = await app.request('/maintenance');
    const res = await app.request('/maintenance', {
      headers: { 'if-none-match': first.headers.get('etag') as string },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it.each([
    ['an invalid value', 'limit=0'],
    ['a repeated parameter', 'limit=1&limit=2'],
  ])('sends same-origin on a 400 for %s', async (_name, query) => {
    const res = await app.request(`/maintenance?${query}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends same-origin on a 500', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.exec('DROP TABLE maintenance_windows');
    const res = await app.request('/maintenance');
    error.mockRestore();
    expect(res.status).toBe(500);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('is not sent on GET /maintenance/overlaps', async () => {
    const res = await app.request('/maintenance/overlaps?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z');
    expect(res.status).toBe(200);
    expect(res.headers.has('cross-origin-resource-policy')).toBe(false);
  });
});
