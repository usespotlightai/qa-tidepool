import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let incId: number;
let sev4Id: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const resolve = (headers?: Record<string, string>) => send('POST', `/incidents/${incId}/resolve`, undefined, headers);
const resolveSev4 = (headers?: Record<string, string>) => send('POST', `/incidents/${sev4Id}/resolve`, undefined, headers);
const ack = (id: number, headers?: Record<string, string>) =>
  send('POST', `/incidents/${id}/acknowledge`, undefined, headers);
const reopen = (id: number, headers?: Record<string, string>) =>
  send('POST', `/incidents/${id}/reopen`, undefined, headers);

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'test', owner_team: 'platform' }))).id;

  // SEV2 incident (requires acknowledge before resolve)
  const inc = (await json<{ id: number }>(
    await send('POST', '/incidents', { service_id: svc, title: 'db down', severity: 'SEV2' }),
  )).id;
  incId = inc;

  // SEV4 incident (can be resolved directly)
  const inc4 = (await json<{ id: number }>(
    await send('POST', '/incidents', { service_id: svc, title: 'minor', severity: 'SEV4' }),
  )).id;
  sev4Id = inc4;
});

describe('POST /incidents/:id/resolve logging', () => {
  it('logs incident.resolved with actor from X-Tidepool-User header', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    await ack(incId, { 'X-Tidepool-User': 'alice' });
    await resolve({ 'X-Tidepool-User': 'alice' });
    expect(spy).toHaveBeenCalledWith(`incident.resolved incident=${incId} by=alice`);
    spy.mockRestore();
  });

  it('logs incident.resolved with by=none when no header and no responder', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    await ack(incId);
    await resolve();
    expect(spy).toHaveBeenCalledWith(`incident.resolved incident=${incId} by=none`);
    spy.mockRestore();
  });

  it('logs incident.resolved with by=<responder> when no header but incident has responder', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    // Create incident with responder
    const svc = (await json<{ id: number }>(
      await send('POST', '/services', { name: 'test2', owner_team: 'platform' }),
    )).id;
    const inc = (await json<{ id: number }>(
      await send('POST', '/incidents', {
        service_id: svc,
        title: 'db down',
        severity: 'SEV2',
        responder: 'bob',
      }),
    )).id;

    await ack(inc);
    await send('POST', `/incidents/${inc}/resolve`);
    expect(spy).toHaveBeenCalledWith(`incident.resolved incident=${inc} by=bob`);
    spy.mockRestore();
  });

  it('does not log incident.resolved on 409 (already resolved)', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    await ack(incId);
    const res1 = await resolve();
    expect(res1.status).toBe(200);

    // Clear spy after first resolve succeeds
    spy.mockClear();

    // Try to resolve again, should get 409
    const res2 = await resolve();
    expect(res2.status).toBe(409);

    // Check that no incident.resolved line was logged (the spy should have no calls related to resolved)
    const resolvedCalls = spy.mock.calls.filter((call) => call[0]?.includes('incident.resolved'));
    expect(resolvedCalls).toHaveLength(0);
    spy.mockRestore();
  });

  it('does not log incident.resolved on 409 when SEV2 not acknowledged', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();

    // Try to resolve without acknowledging
    const res = await resolve();
    expect(res.status).toBe(409);

    // Check that no incident.resolved line was logged
    const resolvedCalls = spy.mock.calls.filter((call) => call[0]?.includes('incident.resolved'));
    expect(resolvedCalls).toHaveLength(0);
    spy.mockRestore();
  });

  it('logs incident.acknowledged and incident.reopen still work', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();

    await ack(incId, { 'X-Tidepool-User': 'alice' });
    expect(spy).toHaveBeenCalledWith(`incident.acknowledged incident=${incId} by=alice`);

    spy.mockClear();
    await resolve();

    spy.mockClear();
    await reopen(incId, { 'X-Tidepool-User': 'bob' });
    expect(spy).toHaveBeenCalledWith(`incident.reopened incident=${incId} by=bob`);

    spy.mockRestore();
  });

  it('logs incident.resolved on SEV4 without acknowledge', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();

    const res = await resolveSev4({ 'X-Tidepool-User': 'charlie' });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith(`incident.resolved incident=${sev4Id} by=charlie`);
    spy.mockRestore();
  });
});
