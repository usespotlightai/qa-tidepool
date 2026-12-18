import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const get = (qs: string) => app.request(`/postmortems${qs}`);

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
});

describe('GET /postmortems repeated query parameters', () => {
  it('accepts a single occurrence of each parameter', async () => {
    for (const q of ['?state=draft', '?service_id=1', '?incident_id=1', '?order=asc', '?q=a', '?limit=1', '?offset=1', '?since=2026-06-01T00:00:00Z']) {
      expect((await get(q)).status, q).toBe(200);
    }
  });

  it('400s naming any repeated parameter, known, unknown or otherwise valid', async () => {
    const cases: [string, string][] = [
      ['?state=draft&state=submitted', 'state'],
      ['?state=draft&state=draft', 'state'],
      ['?service_id=1&service_id=2', 'service_id'],
      ['?incident_id=1&incident_id=2', 'incident_id'],
      ['?q=a&q=b', 'q'],
      ['?order=asc&order=desc', 'order'],
      ['?limit=1&limit=2', 'limit'],
      ['?offset=1&offset=2', 'offset'],
      ['?since=2026-06-01T00:00:00Z&since=2026-06-02T00:00:00Z', 'since'],
      ['?foo=1&foo=2', 'foo'],
      ['?state=draft&limit=1&limit=2', 'limit'],
    ];
    for (const [q, name] of cases) {
      const res = await get(q);
      expect(res.status, q).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: unknown[]; message: string }[] };
      expect(body.error).toBe('invalid request');
      expect(body.issues[0]!.path).toEqual([name]);
      expect(body.issues[0]!.message).toBe(`${name} must not be repeated`);
    }
  });
});
