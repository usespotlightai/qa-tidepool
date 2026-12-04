import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

const compared = ['content-type', 'etag', 'x-content-type-options', 'cache-control', 'x-total-count'];

async function expectHeadLikeGet(path: string, status: number) {
  const get = await app.request(path);
  const head = await app.request(path, { method: 'HEAD' });
  expect(get.status).toBe(status);
  expect(head.status).toBe(status);
  for (const name of compared) {
    expect(head.headers.get(name)).toBe(get.headers.get(name));
  }
  expect(await head.text()).toBe('');
  return head;
}

describe('HEAD /slo', () => {
  it('answers 200 like GET with no body', async () => {
    const head = await expectHeadLikeGet('/slo', 200);
    expect(head.headers.get('etag')).toBeTruthy();
  });

  it('answers a validation error like GET with no body', async () => {
    await expectHeadLikeGet('/slo?limit=0', 400);
  });
});
