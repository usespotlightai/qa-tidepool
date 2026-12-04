import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

beforeEach(async () => {
  const db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
  const created = await app.request('/teams/platform/channels', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'email', address: 'oncall@example.com' }),
  });
  expect(created.status).toBe(201);
});

const compared = ['content-type', 'etag', 'x-content-type-options'];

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

describe('HEAD /teams/:team/channels', () => {
  it('answers 200 like GET with no body', async () => {
    const head = await expectHeadLikeGet('/teams/platform/channels', 200);
    expect(head.headers.get('etag')).toBeTruthy();
  });

  it('answers a validation error like GET with no body', async () => {
    await expectHeadLikeGet('/teams/platform/channels?limit=0', 400);
  });

  it('answers a matching If-None-Match with 304 like GET', async () => {
    const first = await app.request('/teams/platform/channels');
    await expectHeadLikeGet('/teams/platform/channels', 304, {
      'if-none-match': first.headers.get('etag') as string,
    });
  });
});
