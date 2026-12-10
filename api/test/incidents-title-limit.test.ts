import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let serviceId: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const create = (title: string) =>
  send('POST', '/incidents', { service_id: serviceId, title, severity: 'SEV3' });

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-07T12:00:00Z') });
  const res = await send('POST', '/services', { name: 'checkout', owner_team: 'payments' });
  serviceId = ((await res.json()) as { id: number }).id;
});

describe('POST /incidents title limit', () => {
  it('accepts 200 characters', async () => {
    expect((await create('a'.repeat(200))).status).toBe(201);
  });

  it('rejects 201 characters with 400 naming title and creates nothing', async () => {
    const res = await create('a'.repeat(201));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown };
    expect(body.error).toBe('invalid request');
    expect(JSON.stringify(body.issues)).toContain('title');
    const list = (await (await send('GET', '/incidents')).json()) as unknown[];
    expect(list).toHaveLength(0);
  });

  it('counts the trimmed title', async () => {
    const res = await create(`  ${'a'.repeat(200)}  `);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { title: string }).title).toBe('a'.repeat(200));
  });

  it('counts UTF-16 units', async () => {
    expect((await create('é'.repeat(200))).status).toBe(201);
    expect((await create('é'.repeat(201))).status).toBe(400);
  });
});
