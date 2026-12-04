import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const app = createApp(openDb(':memory:'), { now: () => new Date('2026-01-01T00:00:00Z') });

describe('GET /maintenance repeated query parameter', () => {
  it('accepts a single parameter', async () => {
    const res = await app.request('/maintenance?state=active');
    expect(res.status).toBe(200);
  });

  it.each([
    ['state', 'state=active&state=scheduled'],
    ['limit', 'limit=1&limit=2'],
    ['service_id', 'service_id=1&service_id=1'],
    ['since', 'since=2026-01-01T00:00:00Z&since=2026-01-02T00:00:00Z'],
    ['foo', 'foo=1&foo=2'],
  ])('rejects repeated %s with 400 naming it', async (name, qs) => {
    const res = await app.request(`/maintenance?${qs}`, { headers: { 'x-request-id': 'req-1' } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(body.issues[0]!.path).toEqual([name]);
    expect(body.issues[0]!.message).toContain('must not be repeated');
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
