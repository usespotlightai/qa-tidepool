import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let pm: number;
let infoSpy: ReturnType<typeof vi.spyOn>;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' });
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  infoSpy.mockRestore();
});

describe('GET /postmortems/:id/action-items repeated query parameter', () => {
  it.each(['limit=1', 'order=asc', 'offset=0'])('accepts a single parameter %s', async (qs) => {
    const res = await send('GET', `/postmortems/${pm}/action-items?${qs}`);
    expect(res.status).toBe(200);
  });

  it.each([
    ['limit', 'limit=1&limit=2'],
    ['order', 'order=asc&order=desc'],
    ['since', 'since=2026-01-01T00:00:00Z&since=2026-02-01T00:00:00Z'],
    ['offset', 'offset=0&offset=1'],
    ['foo', 'foo=1&foo=2'],
  ])('rejects repeated %s with 400 naming it', async (name, qs) => {
    const res = await send('GET', `/postmortems/${pm}/action-items?${qs}`, undefined, { 'x-request-id': 'req-1' });
    expect(res.status).toBe(400);
    const body = await json<{ issues: { path: string[]; message: string }[] }>(res);
    expect(body.issues[0]!.path).toEqual([name]);
    expect(body.issues[0]!.message).toContain('must not be repeated');
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('checks for a repeated parameter before the 404', async () => {
    const res = await send('GET', '/postmortems/999/action-items?limit=1&limit=2');
    expect(res.status).toBe(400);
  });

  it('logs the rejection', async () => {
    await send('GET', `/postmortems/${pm}/action-items?limit=1&limit=2`);
    expect(infoSpy).toHaveBeenCalledWith('postmortem_action_items.list_rejected reason=repeated_param param="limit"');
  });
});
