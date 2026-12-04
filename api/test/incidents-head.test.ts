import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let tick: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  tick = 0;
  app = createApp(openDb(':memory:'), { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  expect((await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' })).status).toBe(201);
  expect((await send('POST', '/incidents', { service_id: 1, title: 'y', severity: 'SEV2' })).status).toBe(201);
});

const compared = ['content-type', 'etag', 'x-content-type-options', 'cache-control', 'x-total-count'];

async function expectHeadLikeGet(path: string, status: number, headers?: Record<string, string>) {
  const get = await app.request(path, { headers });
  const head = await app.request(path, { method: 'HEAD', headers });
  expect(get.status).toBe(status);
  expect(head.status).toBe(status);
  for (const name of compared) {
    expect(head.headers.get(name)).toBe(get.headers.get(name));
  }
  expect(await head.text()).toBe('');
  return { get, head };
}

describe('HEAD /incidents', () => {
  it('answers 200 like GET with no body', async () => {
    const { get, head } = await expectHeadLikeGet('/incidents', 200);
    expect(head.headers.get('x-total-count')).toBe('2');
    expect(head.headers.get('etag')).toBeTruthy();
    expect(head.headers.get('cache-control')).toBe('no-store');
    expect(head.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await get.text()).length).toBeGreaterThan(0);
  });

  it.each(['?paged=true&limit=0', '?bogus=1', '?severity=SEV9'])('answers 400 for %s like GET with no body', async (q) => {
    await expectHeadLikeGet(`/incidents${q}`, 400);
  });

  it('answers a paged list like GET', async () => {
    await expectHeadLikeGet('/incidents?paged=true', 200);
  });
});
