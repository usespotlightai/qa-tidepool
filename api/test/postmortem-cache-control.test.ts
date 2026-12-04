import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let inc: number;
let resolvedNoPm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const resolvedIncident = async (svc: number) => {
  const id = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${id}/acknowledge`);
  await send('POST', `/incidents/${id}/resolve`);
  return id;
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  inc = await resolvedIncident(svc);
  await send('POST', `/incidents/${inc}/postmortem`);
  resolvedNoPm = await resolvedIncident(svc);
});

describe('GET /incidents/:id/postmortem Cache-Control', () => {
  it('sends no-store on a 200', async () => {
    const res = await send('GET', `/incidents/${inc}/postmortem`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on an unknown incident', async () => {
    const res = await send('GET', '/incidents/99999/postmortem');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store when the incident has no postmortem', async () => {
    const res = await send('GET', `/incidents/${resolvedNoPm}/postmortem`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
