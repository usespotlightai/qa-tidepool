import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

function add(name: string, priority: number, team = 'a', archived = false): void {
  db.prepare('INSERT INTO services (name, owner_team, priority, archived_at) VALUES (?, ?, ?, ?)').run(
    name, team, priority, archived ? '2026-01-01T00:00:00.000Z' : null);
}
const names = async (res: Response) => ((await res.json()) as { name: string }[]).map((s) => s.name);

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
  add('s1', 1);
  add('s3a', 3);
  add('s3b', 3, 'b');
  add('s5', 5);
});

describe('GET /services?priority=', () => {
  it('keeps exact matches and counts them', async () => {
    const res = await app.request('/services?priority=3');
    expect(await names(res)).toEqual(['s3a', 's3b']);
    expect(res.headers.get('x-total-count')).toBe('2');
    const none = await app.request('/services?priority=2');
    expect(await none.json()).toEqual([]);
    expect(none.headers.get('x-total-count')).toBe('0');
  });

  it('counts matches, not the page', async () => {
    const res = await app.request('/services?priority=3&limit=1&offset=1');
    expect(await names(res)).toEqual(['s3b']);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('combines with other filters', async () => {
    add('z3', 3, 'a');
    add('arch3', 3, 'a', true);
    expect(await names(await app.request('/services?priority=3&team=a&sort=name'))).toEqual(['s3a', 'z3']);
    expect(await names(await app.request('/services?priority=3&q=3b'))).toEqual(['s3b']);
    const all = await app.request('/services?priority=3&archived=true&team=a&sort=name');
    expect(await names(all)).toEqual(['arch3', 's3a', 'z3']);
    expect(all.headers.get('x-total-count')).toBe('3');
  });

  it.each(['', '0', '6', 'abc', '3.5', '03', '-1', '3.0', '+3', '%203', '1e0'])('400 for %j', async (v) => {
    const res = await app.request(`/services?priority=${v}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[] }[] };
    expect(body.issues[0]?.path).toEqual(['priority']);
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-total-count')).toBeNull();
  });

  it('400 for a repeated priority', async () => {
    const res = await app.request('/services?priority=1&priority=2');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(body.issues[0]).toMatchObject({ path: ['priority'], message: 'priority must not be repeated' });
  });

  it('supports ETag and 304', async () => {
    const first = await app.request('/services?priority=3');
    const etag = first.headers.get('etag')!;
    const again = await app.request('/services?priority=3', { headers: { 'If-None-Match': etag } });
    expect(again.status).toBe(304);
    expect(again.headers.get('x-total-count')).toBe('2');
  });

  it('logs the filter and rejected values', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await app.request('/services?priority=3');
    await app.request('/services');
    await app.request('/services?priority=9');
    expect(log).toHaveBeenCalledWith('services.listed priority=3 count=2 total=2 sort=-');
    expect(log).toHaveBeenCalledWith('services.listed priority=- count=4 total=4 sort=-');
    expect(warn).toHaveBeenCalledWith('services.invalid_query param=priority value="9"');
    log.mockRestore();
    warn.mockRestore();
  });
});
