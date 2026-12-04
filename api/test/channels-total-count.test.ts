import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;
let db: Db;

async function create(team: string, body: object): Promise<void> {
  const res = await app.request(`/teams/${team}/channels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
}

async function seed(): Promise<void> {
  await create('platform', { kind: 'email', address: 'a@example.com' });
  await create('platform', { kind: 'email', address: 'b@example.com' });
  await create('platform', { kind: 'slack', webhook_url: 'https://hooks.slack.com/services/T/B/X' });
}

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('web', 'other');
});

describe('GET /teams/:team/channels X-Total-Count', () => {
  it('is 0 for a team with no channels', async () => {
    const res = await app.request('/teams/platform/channels');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('is 0 for an unknown team', async () => {
    const res = await app.request('/teams/nobody/channels');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('counts every channel', async () => {
    await seed();
    const res = await app.request('/teams/platform/channels');
    expect(res.headers.get('x-total-count')).toBe('3');
    expect(((await res.json()) as unknown[]).length).toBe(3);
  });

  it('counts before limit', async () => {
    await seed();
    const res = await app.request('/teams/platform/channels?limit=2');
    expect(((await res.json()) as unknown[]).length).toBe(2);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('counts only the kind asked for', async () => {
    await seed();
    const res = await app.request('/teams/platform/channels?kind=email');
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('counts only channels created at or after since', async () => {
    await seed();
    db.prepare("UPDATE notification_channels SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = 1").run();
    const res = await app.request('/teams/platform/channels?since=2021-01-01T00:00:00Z');
    expect(res.headers.get('x-total-count')).toBe('2');
    expect(((await res.json()) as unknown[]).length).toBe(2);
  });

  it('does not count another team', async () => {
    await seed();
    await create('other', { kind: 'email', address: 'z@example.com' });
    const res = await app.request('/teams/other/channels');
    expect(res.headers.get('x-total-count')).toBe('1');
  });

  it('is set on a 304', async () => {
    await seed();
    const first = await app.request('/teams/platform/channels');
    const etag = first.headers.get('etag') as string;
    const res = await app.request('/teams/platform/channels', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is absent on a 400', async () => {
    const res = await app.request('/teams/platform/channels?limit=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });
});
