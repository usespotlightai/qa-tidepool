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
  const res = await send('POST', '/incidents', { service_id: 1, title: 'x', severity: 'SEV1' });
  const id = ((await res.json()) as { id: number }).id;
  await send('POST', `/incidents/${id}/acknowledge`);
  await send('POST', `/incidents/${id}/resolve`);
  expect((await send('POST', `/incidents/${id}/postmortem`)).status).toBe(201);
});

const compared = ['content-type', 'etag', 'x-content-type-options', 'cross-origin-resource-policy', 'cache-control', 'x-total-count'];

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

describe('HEAD /postmortems', () => {
  it('answers 200 like GET with no body', async () => {
    const { get, head } = await expectHeadLikeGet('/postmortems', 200);
    expect(head.headers.get('x-total-count')).toBe('1');
    expect(head.headers.get('etag')).toBeTruthy();
    expect((await get.text()).length).toBeGreaterThan(0);
  });

  it.each(['?limit=0', '?bogus=1'])('answers 400 for %s like GET with no body', async (q) => {
    await expectHeadLikeGet(`/postmortems${q}`, 400);
  });

  it('answers a matching If-None-Match with 304 like GET', async () => {
    const first = await app.request('/postmortems');
    await expectHeadLikeGet('/postmortems', 304, { 'if-none-match': first.headers.get('etag') as string });
  });

  it('answers 404 for an unknown postmortem like GET', async () => {
    await expectHeadLikeGet('/postmortems/999', 404);
  });
});
