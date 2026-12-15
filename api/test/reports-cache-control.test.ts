import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
});

describe.each(['/reports/volume', '/reports/response-times'])('GET %s Cache-Control', (path) => {
  it('sends no-store on a 200', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a schema 400', async () => {
    const res = await app.request(`${path}?days=0`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a from-after-to 400', async () => {
    const res = await app.request(`${path}?from=2026-06-10T00:00:00Z&to=2026-06-01T00:00:00Z`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /reports/incidents.csv Cache-Control', () => {
  const path = '/reports/incidents.csv';

  it('sends no-store on a 200 and keeps the CSV headers', async () => {
    const res = await app.request(`${path}?from=2026-06-01T00:00:00Z&to=2026-06-02T00:00:00Z`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="incidents-2026-06-01_2026-06-02.csv"');
  });

  it('sends no-store on a schema 400 (from and to missing)', async () => {
    const res = await app.request(path);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a from-after-to 400', async () => {
    const res = await app.request(`${path}?from=2026-06-10T00:00:00Z&to=2026-06-01T00:00:00Z`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a range-too-long 400', async () => {
    const res = await app.request(`${path}?from=2025-01-01T00:00:00Z&to=2026-06-01T00:00:00Z`);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('neighbouring report routes', () => {
  it.each(['/reports/weekly'])('%s sends no cache-control', async (path) => {
    const res = await app.request(path);
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
