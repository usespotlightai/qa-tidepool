import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

type Row = { service_name: string };
const names = async (res: Response) => ((await res.json()) as Row[]).map((r) => r.service_name);

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db);
  const ins = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  ins.run('a-1', 'alpha');
  ins.run('a-2', 'alpha');
  ins.run('b-1', 'beta');
  ins.run('b-2', 'beta');
  db.prepare("UPDATE services SET archived_at = '2026-01-01T00:00:00Z' WHERE name IN ('a-2', 'b-1', 'b-2')").run();
});

describe('GET /slo and archived services', () => {
  it('omits them and counts only the rest', async () => {
    const res = await app.request('/slo');
    expect(await names(res)).toEqual(['a-1']);
    expect(res.headers.get('x-total-count')).toBe('1');
  });

  it('combines with team, order, limit and offset', async () => {
    const res = await app.request('/slo?team=alpha&order=desc&limit=1&offset=0');
    expect(await names(res)).toEqual(['a-1']);
    expect(res.headers.get('x-total-count')).toBe('1');
    const off = await app.request('/slo?offset=1');
    expect(await off.json()).toEqual([]);
    expect(off.headers.get('x-total-count')).toBe('1');
  });

  it('gives [] and 0 for a team with only archived services', async () => {
    const res = await app.request('/slo?team=beta');
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it('brings a service back when unarchived, and the ETag changes', async () => {
    const before = await app.request('/slo');
    const etag = before.headers.get('etag')!;
    db.prepare("UPDATE services SET archived_at = NULL WHERE name = 'b-1'").run();
    const after = await app.request('/slo', { headers: { 'If-None-Match': etag } });
    expect(after.status).toBe(200);
    expect(await names(after)).toEqual(['a-1', 'b-1']);
    expect(after.headers.get('x-total-count')).toBe('2');
  });

  it('still serves GET /services/:id/slo for an archived service', async () => {
    const { id } = db.prepare("SELECT id FROM services WHERE name = 'a-2'").get() as { id: number };
    expect((await app.request(`/services/${id}/slo`)).status).toBe(200);
  });
});
