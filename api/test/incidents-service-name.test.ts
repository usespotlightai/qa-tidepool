import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;
let id: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const get = (headers: Record<string, string> = {}) => send('GET', `/incidents/${id}`, undefined, headers);

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  id = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'one', severity: 'SEV3' }))).id;
});

describe('service_name on single-incident responses', () => {
  it('GET /incidents/:id returns the service name', async () => {
    expect((await json<{ service_name: string }>(await get())).service_name).toBe('checkout');
  });

  it('is still present after the service is archived', async () => {
    expect((await send('POST', `/services/${svc}/archive`)).status).toBe(200);
    expect((await json<{ service_name: string }>(await get())).service_name).toBe('checkout');
  });

  it('keeps the ETag stable and answers 304', async () => {
    const etag = (await get()).headers.get('etag') as string;
    expect((await get()).headers.get('etag')).toBe(etag);
    expect((await get({ 'if-none-match': etag })).status).toBe(304);
  });

  it('is on the create response but not on the list', async () => {
    const created = await json<{ service_name: string }>(
      await send('POST', '/incidents', { service_id: svc, title: 'two', severity: 'SEV3' }),
    );
    expect(created.service_name).toBe('checkout');
    const list = await json<Record<string, unknown>[]>(await send('GET', '/incidents'));
    expect(list.length).toBeGreaterThan(0);
    for (const i of list) expect(i).not.toHaveProperty('service_name');
  });
});
