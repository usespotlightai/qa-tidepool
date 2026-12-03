import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

// A 404 must name the missing resource and its id, e.g. `incident 12 not found`.
// The catch-all unknown-route handler in app.ts has no resource, so it is exempt.
describe('404 messages', () => {
  it('no route returns a bare "not found"', () => {
    const dir = join(__dirname, '..', 'src', 'routes');
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      readFileSync(join(dir, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/error:\s*['"`]not found['"`]/i.test(line)) offenders.push(`${file}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it.each(['POST', 'GET'])('public-updates %s names the incident', async (method) => {
    const app = createApp(openDb(':memory:'));
    for (const id of ['9999', 'abc']) {
      const res = await app.request(`/incidents/${id}/public-updates`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ status: 'identified', message: 'm' }) : undefined,
      });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toContain(`incident ${id}`);
    }
  });
});

describe('incident export 404 messages', () => {
  it('names the incident', async () => {
    const app = createApp(openDb(':memory:'));
    for (const id of ['9999', 'abc']) {
      const res = await app.request(`/incidents/${id}/export`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe(`incident ${id} not found`);
    }
  });
});

describe('maintenance 404 messages', () => {
  const app = createApp(openDb(':memory:'));
  const body = { title: 't', starts_at: '2099-01-01T00:00:00.000Z', ends_at: '2099-01-01T01:00:00.000Z' };
  const call = async (method: string, path: string, payload?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    return { status: res.status, error: ((await res.json()) as { error: string }).error };
  };
  it('names the service and id', async () => {
    expect(await call('POST', '/services/42/maintenance', body)).toEqual({ status: 404, error: 'service 42 not found' });
    expect(await call('GET', '/services/42/maintenance')).toEqual({ status: 404, error: 'service 42 not found' });
  });
  it('names the maintenance window and id', async () => {
    const want = { status: 404, error: 'maintenance window 42 not found' };
    expect(await call('GET', '/maintenance/42')).toEqual(want);
    expect(await call('PATCH', '/maintenance/42', { title: 'x' })).toEqual(want);
    expect(await call('POST', '/maintenance/42/cancel')).toEqual(want);
  });
});

describe('incident tags 404 messages', () => {
  it('names the incident', async () => {
    const app = createApp(openDb(':memory:'));
    for (const id of ['9999', 'abc']) {
      const res = await app.request(`/incidents/${id}/tags`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags: ['db'] }),
      });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe(`incident ${id} not found`);
    }
  });
});

describe('service incidents 404 messages', () => {
  it('names the service', async () => {
    const app = createApp(openDb(':memory:'));
    for (const id of ['9999', 'abc']) {
      const res = await app.request(`/services/${id}/incidents`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe(`service ${id} not found`);
    }
  });
});
