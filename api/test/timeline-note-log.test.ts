import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let incId: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  app = createApp(openDb(':memory:'));
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'test', owner_team: 'platform' }))).id;
  incId = (await json<{ id: number }>(
    await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV3' }),
  )).id;
});

const lines = (...spies: { mock: { calls: unknown[][] } }[]) =>
  spies.flatMap((s) => s.mock.calls.map((a) => a.join(' ')));

describe('POST /incidents/:id/timeline logging', () => {
  it('logs the incident id and trimmed note length on 201', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const res = await send('POST', `/incidents/${incId}/timeline`, { body: '  hello  ' });
    expect(res.status).toBe(201);
    expect(spy).toHaveBeenCalledWith(`incident.timeline_note_added incident_id=${incId} length=5`);
    spy.mockRestore();
  });

  it('never logs the note text or author', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('POST', `/incidents/${incId}/timeline`, { body: 'secret-xyz', author: 'author-abc' });
    const all = lines(info, log);
    expect(all.some((l) => l.includes('timeline_note_added'))).toBe(true);
    expect(all.some((l) => l.includes('secret-xyz') || l.includes('author-abc'))).toBe(false);
    info.mockRestore();
    log.mockRestore();
  });

  it('logs nothing on 404, 400 and 415', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await send('POST', '/incidents/99999/timeline', { body: 'a' })).status).toBe(404);
    expect((await send('POST', `/incidents/${incId}/timeline`, { body: '   ' })).status).toBe(400);
    expect((await send('POST', `/incidents/${incId}/timeline`, { body: 'a'.repeat(2001) })).status).toBe(400);
    expect((await send('POST', `/incidents/${incId}/timeline`, 'body=a', { 'content-type': 'text/plain' })).status).toBe(415);
    expect(lines(info, log).some((l) => l.includes('timeline_note_added'))).toBe(false);
    info.mockRestore();
    log.mockRestore();
  });
});
