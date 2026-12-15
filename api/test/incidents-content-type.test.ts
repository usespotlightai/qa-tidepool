import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

const valid = { service_id: 1, title: 'down', severity: 'SEV3' };
const post = (headers: Record<string, string>, body: string = JSON.stringify(valid)) =>
  app.request('/incidents', { method: 'POST', headers, body });
const count = (): number => (db.prepare('SELECT COUNT(*) AS n FROM incidents').get() as { n: number }).n;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z') });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /incidents content type', () => {
  it.each([
    ['text/plain', { 'content-type': 'text/plain' }],
    ['a form post', { 'content-type': 'application/x-www-form-urlencoded' }],
    ['a missing type', {}],
  ])('answers 415 for %s and creates nothing', async (_name, headers) => {
    const res = await post(headers);
    expect(res.status).toBe(415);
    expect(((await res.json()) as { error: string }).error).toBe('unsupported media type');
    expect(count()).toBe(0);
  });

  it('answers 415, not 400, for a garbage body', async () => {
    expect((await post({ 'content-type': 'text/plain' }, '{not json')).status).toBe(415);
  });

  it('accepts application/json with a charset and in any case', async () => {
    expect((await post({ 'content-type': 'application/json; charset=utf-8' })).status).toBe(201);
    expect((await post({ 'content-type': 'Application/JSON' })).status).toBe(201);
  });

  it('still answers 400 for an invalid body with the right type', async () => {
    const res = await post({ 'content-type': 'application/json' }, '{}');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });

  it('logs the rejection without the body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await post({ 'content-type': 'text/plain' }, 'secret-title');
    const lines = [info, warn, log].flatMap((s) => s.mock.calls.map((c: unknown[]) => String(c[0])));
    const line = lines.find((l) => l.includes('validation.unsupported_media_type'));
    expect(line).toContain('method=POST path=/incidents content_type=text/plain');
    expect(lines.join('\n')).not.toContain('secret-title');
  });
});
