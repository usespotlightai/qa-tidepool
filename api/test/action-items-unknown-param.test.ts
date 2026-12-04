import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: '2026-07-01' });
});

describe('GET /action-items unknown query parameters', () => {
  it('accepts a known parameter', async () => {
    const res = await send('GET', '/action-items?status=open');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Total-Count')).toBe('1');
    expect(await json<unknown[]>(res)).toHaveLength(1);
  });

  it('rejects an unknown parameter with 400 naming it', async () => {
    const res = await send('GET', '/action-items?bogus=1');
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Total-Count')).toBeNull();
    const body = await json<{ error: string; issues: { code: string; keys?: string[]; message: string }[] }>(res);
    expect(body.error).toBe('invalid request');
    const issue = body.issues.find((i) => i.code === 'unrecognized_keys');
    expect(issue?.keys).toContain('bogus');
    expect(issue?.message).toContain('bogus');
  });

  it('rejects an unknown parameter alongside a known one', async () => {
    const res = await send('GET', '/action-items?status=open&bogus=1');
    expect(res.status).toBe(400);
  });
});
