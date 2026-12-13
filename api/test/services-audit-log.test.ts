import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00.000Z') });
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const lines = () => info.mock.calls.map((c: unknown[]) => String(c[0]));
const create = async (name = 'checkout') =>
  (await (await send('POST', '/services', { name, owner_team: 'payments' })).json()) as { id: number };

describe('service audit logging', () => {
  it('logs create', async () => {
    const s = await create();
    expect(lines()).toEqual([`service.created id=${s.id}`]);
  });

  it('logs update with field names only', async () => {
    const s = await create();
    info.mockClear();
    await send('PATCH', `/services/${s.id}`, { name: 'secret-name', priority: 2 });
    expect(lines()).toEqual([`service.updated id=${s.id} fields=name,priority`]);
  });

  it('logs delete', async () => {
    const s = await create();
    info.mockClear();
    expect((await send('DELETE', `/services/${s.id}`)).status).toBe(204);
    expect(lines()).toEqual([`service.deleted id=${s.id}`]);
  });

  it('logs nothing on refused or failed requests', async () => {
    const a = await create('a');
    const b = await create('b');
    info.mockClear();
    expect((await send('POST', '/services', { name: 'A', owner_team: 'x' })).status).toBe(409);
    expect((await send('PATCH', `/services/${b.id}`, { name: 'a' })).status).toBe(409);
    expect((await send('PATCH', '/services/999', { name: 'z' })).status).toBe(404);
    expect((await send('DELETE', '/services/999')).status).toBe(404);
    expect((await send('POST', '/services', {})).status).toBe(400);
    expect(lines().filter((l: string) => l.startsWith('service.'))).toEqual([]);
    expect(a.id).toBeGreaterThan(0);
  });

  it('logs only the refusal when delete is blocked by incidents', async () => {
    const s = await create();
    await send('POST', '/incidents', { service_id: s.id, title: 'down', severity: 'SEV3' });
    info.mockClear();
    expect((await send('DELETE', `/services/${s.id}`)).status).toBe(409);
    expect(lines().every((l: string) => l.startsWith('service.delete refused'))).toBe(true);
    expect(lines()).toHaveLength(1);
  });
});
