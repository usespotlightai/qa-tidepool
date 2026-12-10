import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const now = new Date('2026-01-01T00:00:00.000Z');
let app: Hono;

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => now });
});
afterEach(() => vi.restoreAllMocks());

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const at = (h: number) => new Date(now.getTime() + h * 3600_000).toISOString();
const body = (s = 1, e = 2) => ({ title: 'Upgrade', starts_at: at(s), ends_at: at(e) });
const newService = async (): Promise<number> =>
  ((await (await send('POST', '/services', { name: 'checkout', owner_team: 'payments' })).json()) as { id: number }).id;

describe('POST /services/:id/maintenance on an archived service', () => {
  it('answers 409 naming the service, creates nothing and logs the refusal', async () => {
    const id = await newService();
    await send('POST', `/services/${id}/archive`);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const res = await send('POST', `/services/${id}/maintenance`, body());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: `service ${id} is archived` });
    expect(await (await send('GET', `/services/${id}/maintenance`)).json()).toEqual([]);
    expect(info).toHaveBeenCalledWith(`maintenance.create refused service=${id} reason=archived`);
  });

  it('succeeds again after unarchive, and on a never-archived service', async () => {
    const id = await newService();
    expect((await send('POST', `/services/${id}/maintenance`, body(1, 2))).status).toBe(201);
    await send('POST', `/services/${id}/archive`);
    await send('POST', `/services/${id}/unarchive`);
    expect((await send('POST', `/services/${id}/maintenance`, body(3, 4))).status).toBe(201);
  });

  it('answers 409 whatever the body or content type', async () => {
    const id = await newService();
    await send('POST', `/services/${id}/archive`);
    expect((await send('POST', `/services/${id}/maintenance`, { nope: 1 })).status).toBe(409);
    expect((await send('POST', `/services/${id}/maintenance`, body(), { 'content-type': 'text/plain' })).status).toBe(409);
  });

  it('still answers 404 for an unknown service', async () => {
    expect((await send('POST', '/services/999/maintenance', body())).status).toBe(404);
  });

  it('leaves existing windows editable and cancelable', async () => {
    const id = await newService();
    const w = (await (await send('POST', `/services/${id}/maintenance`, body())).json()) as { id: number };
    await send('POST', `/services/${id}/archive`);
    expect((await send('PATCH', `/maintenance/${w.id}`, { title: 'Renamed' })).status).toBe(200);
    expect((await send('POST', `/maintenance/${w.id}/cancel`)).status).toBe(200);
  });
});
