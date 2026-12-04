import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const slo = (path = '/slo', headers: Record<string, string> = {}) => app.request(path, { headers });

beforeEach(() => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run('checkout', 'platform');
  const clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(db, { now: () => clock });
});

describe('GET /slo X-Request-Id', () => {
  it('echoes a valid id on 200', async () => {
    const res = await slo('/slo', { 'x-request-id': 'req-abc 123' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('req-abc 123');
  });

  it('sends none when the request has none', async () => {
    const res = await slo();
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes 128 characters but not 129', async () => {
    expect((await slo('/slo', { 'x-request-id': 'a'.repeat(128) })).headers.get('x-request-id')).toBe('a'.repeat(128));
    expect((await slo('/slo', { 'x-request-id': 'a'.repeat(129) })).headers.has('x-request-id')).toBe(false);
  });

  it('does not echo a non-printable or non-ASCII value', async () => {
    for (const v of ['ab\x7fcd', 'café']) {
      const res = await slo('/slo', { 'x-request-id': v });
      expect(res.status).toBe(200);
      expect(res.headers.has('x-request-id')).toBe(false);
    }
  });

  it('does not echo an empty value', async () => {
    const res = await slo('/slo', { 'x-request-id': '' });
    expect(res.status).toBe(200);
    expect(res.headers.has('x-request-id')).toBe(false);
  });

  it('echoes on 304', async () => {
    const etag = (await slo()).headers.get('etag') as string;
    const res = await slo('/slo', { 'if-none-match': etag, 'x-request-id': 'r1' });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-request-id')).toBe('r1');
  });

  it('echoes on a validation error', async () => {
    const res = await slo('/slo?limit=0', { 'x-request-id': 'r2' });
    expect(res.status).toBe(400);
    expect(res.headers.get('x-request-id')).toBe('r2');
  });

  it('leaves the other headers and the body as they were', async () => {
    const plain = await slo();
    const echoed = await slo('/slo', { 'x-request-id': 'r3' });
    const others = (res: Response) => [...res.headers].filter(([name]) => name !== 'x-request-id');
    expect(echoed.headers.get('cache-control')).toBe('no-store');
    expect(others(echoed)).toEqual(others(plain));
    expect(await echoed.text()).toBe(await plain.text());
  });
});
