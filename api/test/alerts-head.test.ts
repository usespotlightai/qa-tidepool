import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let sid: number;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db);
  sid = Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform').lastInsertRowid);
});

const compared = ['content-type', 'etag', 'x-content-type-options', 'x-total-count'];

async function expectHeadLikeGet(path: string, status: number, headers?: Record<string, string>) {
  const get = await app.request(path, { headers });
  const head = await app.request(path, { method: 'HEAD', headers });
  expect(get.status).toBe(status);
  expect(head.status).toBe(status);
  for (const name of compared) {
    expect(head.headers.get(name)).toBe(get.headers.get(name));
  }
  expect(await head.text()).toBe('');
  return head;
}

describe('HEAD /services/:id/alerts', () => {
  it('answers 200 like GET with no body', async () => {
    const head = await expectHeadLikeGet(`/services/${sid}/alerts`, 200);
    expect(head.headers.get('etag')).toBeTruthy();
  });

  it('answers 404 for an unknown service like GET with no body', async () => {
    await expectHeadLikeGet('/services/999999/alerts', 404);
  });

  it('answers 404 for a non-numeric id like GET with no body', async () => {
    await expectHeadLikeGet('/services/abc/alerts', 404);
  });

  it('answers a validation error like GET with no body', async () => {
    await expectHeadLikeGet(`/services/${sid}/alerts?limit=0`, 400);
  });

  it('answers a matching If-None-Match with 304 like GET', async () => {
    const first = await app.request(`/services/${sid}/alerts`);
    await expectHeadLikeGet(`/services/${sid}/alerts`, 304, {
      'if-none-match': first.headers.get('etag') as string,
    });
  });
});
