import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const list = (headers: Record<string, string> = {}, qs = '') => send('GET', `/incidents${qs}`, undefined, headers);
const create = (title: string) => send('POST', '/incidents', { service_id: svc, title, severity: 'SEV3' });

beforeEach(async () => {
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock });
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  await create('one');
  await create('two');
});

describe('GET /incidents Vary', () => {
  it('sends Vary: Accept-Encoding on 200', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on 304', async () => {
    const etag = (await list()).headers.get('etag') as string;
    const res = await list({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });

  it('sends Vary: Accept-Encoding on a validation error', async () => {
    const res = await list({}, '?limit=abc&paged=true');
    expect(res.status).toBe(400);
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
  });
});
