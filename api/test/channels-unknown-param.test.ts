import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { TEST_KEY } from './secret-key.js';

let app: Hono;

beforeEach(() => {
  const db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z'), secretKey: TEST_KEY });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

describe('GET /teams/:team/channels unknown query parameters', () => {
  it('accepts a known parameter', async () => {
    expect((await app.request('/teams/platform/channels?kind=email')).status).toBe(200);
  });

  it('rejects an unknown parameter with 400 naming it', async () => {
    const res = await app.request('/teams/platform/channels?bogus=1');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { code: string; keys?: string[]; message: string }[] };
    expect(body.error).toBe('invalid request');
    const issue = body.issues.find((i) => i.code === 'unrecognized_keys');
    expect(issue?.keys).toContain('bogus');
    expect(issue?.message).toContain('bogus');
  });

  it('rejects an unknown parameter alongside a known one', async () => {
    expect((await app.request('/teams/platform/channels?kind=email&bogus=1')).status).toBe(400);
  });
});
