import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;

const UNSUPPORTED = { error: 'unsupported media type', detail: 'Content-Type must be application/json' };
const json = { 'content-type': 'application/json' };
const text = { 'content-type': 'text/plain' };

const post = (headers: Record<string, string>, body: string | Blob = JSON.stringify({ name: 'search', owner_team: 'core' })) =>
  app.request('/services', { method: 'POST', headers, body });
const patch = (path: string, headers: Record<string, string>, body: string | Blob = JSON.stringify({ name: 'renamed' })) =>
  app.request(path, { method: 'PATCH', headers, body });
const count = (): number => (db.prepare('SELECT COUNT(*) AS n FROM services').get() as { n: number }).n;
const row = (): unknown => db.prepare('SELECT * FROM services WHERE id = 1').get();

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-01T12:00:00.000Z') });
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('api', 'platform');
});

afterEach(() => {
  vi.restoreAllMocks();
});

// An untyped Blob, not a string: fetch types a string body as text/plain, so the header would not be missing.
const wrongTypes: [string, Record<string, string>, (s: string) => string | Blob][] = [
  ['text/plain', text, (s) => s],
  ['a form post', { 'content-type': 'application/x-www-form-urlencoded' }, (s) => s],
  ['a missing type', {}, (s) => new Blob([s])],
];

describe('POST /services content type', () => {
  it.each(wrongTypes)('answers 415 for %s and creates nothing', async (_name, headers, body) => {
    const res = await post(headers, body(JSON.stringify({ name: 'search', owner_team: 'core' })));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(UNSUPPORTED);
    expect(count()).toBe(1);
  });

  it('answers 415, not 400, for a garbage body', async () => {
    expect((await post(text, '{not json')).status).toBe(415);
  });

  it('answers 415, not 409, for a taken name', async () => {
    expect((await post(text, JSON.stringify({ name: 'api', owner_team: 'core' }))).status).toBe(415);
  });

  it.each(['application/json', 'application/json; charset=utf-8', 'APPLICATION/JSON'])(
    'accepts %s',
    async (type) => {
      const res = await post({ 'content-type': type }, JSON.stringify({ name: `svc ${type}`, owner_team: 'core' }));
      expect(res.status).toBe(201);
    },
  );

  it('still answers 400 for an invalid body with the right type', async () => {
    const res = await post(json, '{}');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid request');
  });

  it('logs the rejection without the body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await post(text, 'secret-name');
    const lines = info.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toContain('validation.unsupported_media_type method=POST path=/services content_type=text/plain');
    expect(lines.join('\n')).not.toContain('secret-name');
  });
});

describe('PATCH /services/:id content type', () => {
  it.each(wrongTypes)('answers 415 for %s and changes nothing', async (_name, headers, body) => {
    const before = row();
    const res = await patch('/services/1', headers, body(JSON.stringify({ name: 'renamed' })));
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(UNSUPPORTED);
    expect(row()).toEqual(before);
  });

  it('answers 415, not 400, for a garbage body', async () => {
    expect((await patch('/services/1', text, '{not json')).status).toBe(415);
  });

  it('answers 415, not 404, for an unknown id', async () => {
    expect((await patch('/services/9999', text)).status).toBe(415);
    expect((await patch('/services/abc', text)).status).toBe(415);
    expect((await patch('/services/9999', json)).status).toBe(404);
  });

  it('answers 415, not 409, for a taken name', async () => {
    db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('web', 'platform');
    expect((await patch('/services/1', text, JSON.stringify({ name: 'web' }))).status).toBe(415);
    expect((await patch('/services/1', json, JSON.stringify({ name: 'web' }))).status).toBe(409);
  });

  it.each(['application/json', 'application/json; charset=utf-8', 'APPLICATION/JSON'])(
    'accepts %s',
    async (type) => {
      const res = await patch('/services/1', { 'content-type': type }, JSON.stringify({ owner_team: type }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: 1, owner_team: type });
    },
  );

  it('logs the rejection without the body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await patch('/services/1', text, 'secret-name');
    const lines = info.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toContain('validation.unsupported_media_type method=PATCH path=/services/:id content_type=text/plain');
    expect(lines.join('\n')).not.toContain('secret-name');
  });
});
