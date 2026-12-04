import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

function seed(n: number): void {
  for (let i = 1; i <= n; i++) db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(`svc-${i}`, 'team');
}

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
});

describe('GET /slo X-Total-Count', () => {
  it('is 0 on an empty list', async () => {
    const res = await app.request('/slo');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('counts every service', async () => {
    seed(3);
    const res = await app.request('/slo');
    expect(res.headers.get('x-total-count')).toBe('3');
    expect(((await res.json()) as unknown[]).length).toBe(3);
  });

  it('counts before limit', async () => {
    seed(3);
    const res = await app.request('/slo?limit=2');
    expect(((await res.json()) as unknown[]).length).toBe(2);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is present on a 304', async () => {
    seed(3);
    const etag = (await app.request('/slo')).headers.get('etag') as string;
    const res = await app.request('/slo', { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is absent on a 400', async () => {
    seed(3);
    const res = await app.request('/slo?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});
