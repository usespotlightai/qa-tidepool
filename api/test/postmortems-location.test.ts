import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let svc: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const incident = async (severity: string, resolve: boolean) => {
  const res = await send('POST', '/incidents', { service_id: svc, title: 'db down', severity });
  const id = ((await res.json()) as { id: number }).id;
  if (resolve) {
    await send('POST', `/incidents/${id}/acknowledge`);
    await send('POST', `/incidents/${id}/resolve`);
  }
  return id;
};

beforeEach(async () => {
  const t = new Date('2026-01-07T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => t });
  svc = ((await (await send('POST', '/services', { name: 'checkout', owner_team: 'payments' })).json()) as {
    id: number;
  }).id;
});

describe('POST /incidents/:id/postmortem Location', () => {
  it('sends Location with the 201 and it resolves to the postmortem', async () => {
    const id = await incident('SEV1', true);
    const res = await send('POST', `/incidents/${id}/postmortem`);
    const body = (await res.json()) as { id: number };
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toBe(`/postmortems/${body.id}`);
    const got = await send('GET', res.headers.get('location')!);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { id: number }).id).toBe(body.id);
  });

  it('sends no Location on 404 or 409', async () => {
    const unknown = await send('POST', '/incidents/99999/postmortem');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('location')).toBeNull();

    const open = await incident('SEV1', false);
    const notResolved = await send('POST', `/incidents/${open}/postmortem`);
    expect(notResolved.status).toBe(409);
    expect(notResolved.headers.get('location')).toBeNull();

    const sev3 = await incident('SEV3', true);
    const lowSev = await send('POST', `/incidents/${sev3}/postmortem`);
    expect(lowSev.status).toBe(409);
    expect(lowSev.headers.get('location')).toBeNull();

    const id = await incident('SEV2', true);
    expect((await send('POST', `/incidents/${id}/postmortem`)).status).toBe(201);
    const dup = await send('POST', `/incidents/${id}/postmortem`);
    expect(dup.status).toBe(409);
    expect(dup.headers.get('location')).toBeNull();
  });
});
