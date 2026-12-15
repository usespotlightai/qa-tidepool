import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

const post = (team: string, body: unknown = { kind: 'email', address: 'a@example.com' }, type = 'application/json') =>
  app.request(`/teams/${encodeURIComponent(team)}/channels`, {
    method: 'POST',
    headers: { 'content-type': type },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { secretKey: TEST_KEY });
  const ins = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  ins.run('api', 'platform');
  ins.run('web', 'a b&c');
});

describe('POST /teams/:team/channels Location', () => {
  it('sends the channel URL with the 201, and it resolves', async () => {
    const res = await post('platform');
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: number };
    const loc = res.headers.get('location');
    expect(loc).toBe(`/teams/platform/channels/${body.id}`);
    const got = await app.request(loc as string);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(body);
  });

  it('points a second create at the next id', async () => {
    const a = (await (await post('platform')).json()) as { id: number };
    const res = await post('platform', { kind: 'email', address: 'b@example.com' });
    expect(res.headers.get('location')).toBe(`/teams/platform/channels/${a.id + 1}`);
  });

  it('URL-encodes the team', async () => {
    const res = await post('a b&c');
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    const loc = res.headers.get('location');
    expect(loc).toBe(`/teams/a%20b%26c/channels/${id}`);
    expect((await app.request(loc as string)).status).toBe(200);
  });

  it('sends none on 400, 404, 409 and 415', async () => {
    expect((await post('platform', { kind: 'nope' })).status).toBe(400);
    expect((await post('nobody')).status).toBe(404);
    await post('platform', { kind: 'email', address: 'a@example.com', name: 'x' });
    const dup = await post('platform', { kind: 'email', address: 'a@example.com', name: 'x' });
    expect(dup.status).toBe(409);
    const bad = await post('platform', {}, 'text/plain');
    expect(bad.status).toBe(415);
    for (const r of [dup, bad]) expect(r.headers.get('location')).toBeNull();
    expect((await post('nobody')).headers.get('location')).toBeNull();
    expect((await post('platform', { kind: 'nope' })).headers.get('location')).toBeNull();
  });
});
