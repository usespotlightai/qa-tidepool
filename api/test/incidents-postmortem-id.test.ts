import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let id: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  const i = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1', responder: 'sam' });
  id = ((await i.json()) as { id: number }).id;
});

describe('GET /incidents/:id postmortem_id', () => {
  it('is null when there is no postmortem', async () => {
    const body = (await (await send('GET', `/incidents/${id}`)).json()) as Record<string, unknown>;
    expect(body).toHaveProperty('postmortem_id', null);
  });

  it('is the postmortem id, and the ETag changes with it', async () => {
    const before = await send('GET', `/incidents/${id}`);
    await send('POST', `/incidents/${id}/acknowledge`);
    await send('POST', `/incidents/${id}/resolve`);
    const mid = await send('GET', `/incidents/${id}`);
    const created = await send('POST', `/incidents/${id}/postmortem`);
    expect(created.status).toBe(201);
    const pmId = ((await created.json()) as { id: number }).id;
    const after = await send('GET', `/incidents/${id}`);
    expect(((await after.json()) as { postmortem_id: number }).postmortem_id).toBe(pmId);
    expect(after.headers.get('etag')).not.toBe(mid.headers.get('etag'));
    expect(before.headers.get('etag')).not.toBe(after.headers.get('etag'));
    const cond = await send('GET', `/incidents/${id}`, undefined, { 'if-none-match': after.headers.get('etag')! });
    expect(cond.status).toBe(304);
  });

  it('keeps the 404 for an unknown id', async () => {
    const r = await send('GET', '/incidents/999');
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'incident 999 not found' });
  });
});
