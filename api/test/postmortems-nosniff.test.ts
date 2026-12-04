import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mkPostmortem = async (): Promise<number> => {
  const inc = (await (await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).json()) as {
    id: number;
  };
  await send('POST', `/incidents/${inc.id}/acknowledge`);
  await send('POST', `/incidents/${inc.id}/resolve`);
  const pm = (await (await send('POST', `/incidents/${inc.id}/postmortem`)).json()) as { id: number };
  return pm.id;
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-03-01T12:00:00.000Z') });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
});

describe('GET /postmortems/:id nosniff', () => {
  it('sets X-Content-Type-Options on a found postmortem', async () => {
    const id = await mkPostmortem();
    const res = await send('GET', `/postmortems/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each(['9999', 'abc'])('sets it on the 404 for %s', async (missing) => {
    const res = await send('GET', `/postmortems/${missing}`);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('does not set it on PATCH', async () => {
    const id = await mkPostmortem();
    const res = await send('PATCH', `/postmortems/${id}`, { summary: 'new' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBeNull();
  });
});
