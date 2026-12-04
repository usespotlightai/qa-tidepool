import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let id: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2030-05-06T07:08:09.000Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  id = ((await (await send('POST', '/incidents', { service_id: 1, title: 'db down', severity: 'SEV1' })).json()) as { id: number }).id;
});

describe('GET /incidents/:id/timeline query parameters', () => {
  it('returns the entries with no query', async () => {
    const res = await send('GET', `/incidents/${id}/timeline`);
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  it('rejects an unknown parameter, naming it', async () => {
    const res = await send('GET', `/incidents/${id}/timeline?foo=bar`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('foo');
  });

  it('names every unknown parameter, and rejects empty and repeated keys', async () => {
    const both = await send('GET', `/incidents/${id}/timeline?foo=1&bar=2`);
    expect(both.status).toBe(400);
    const text = JSON.stringify(((await both.json()) as { issues: unknown[] }).issues);
    expect(text).toContain('foo');
    expect(text).toContain('bar');
    expect((await send('GET', `/incidents/${id}/timeline?foo=1&foo=2`)).status).toBe(400);
    expect((await send('GET', `/incidents/${id}/timeline?x=`)).status).toBe(400);
  });

  it('answers 404 before checking the query', async () => {
    const res = await send('GET', '/incidents/999/timeline?foo=1');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'incident 999 not found' });
  });

  it('leaves POST untouched', async () => {
    const res = await send('POST', `/incidents/${id}/timeline?foo=1`, { body: 'hello' });
    expect(res.status).toBe(201);
  });
});
