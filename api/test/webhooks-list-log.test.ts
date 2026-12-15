import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { TEST_KEY } from './secret-key.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;
let clock: Date;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(openDb(':memory:'), { now: () => clock, secretKey: TEST_KEY });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /webhooks log webhooks.listed', () => {
  it('logs count=0 for empty list with no filters', async () => {
    const res = await send('GET', '/webhooks');
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(0);

    // Filter for the webhooks.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({ event: 'webhooks.listed', count: 0 });
    expect(logObj).not.toHaveProperty('service_id');
    expect(logObj).not.toHaveProperty('paused');
    expect(logObj).not.toHaveProperty('event_type');
  });

  it('logs count=3 for non-empty list', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let n = 0; n < 3; n++) {
      await send('POST', '/webhooks', {
        url: `https://example.com/webhook${n}`,
        event_types: ['incident.created'],
        service_id: svc,
      });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/webhooks');
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(3);

    // Filter for the webhooks.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({ event: 'webhooks.listed', count: 3 });
    expect(logObj).not.toHaveProperty('service_id');
    expect(logObj).not.toHaveProperty('paused');
    expect(logObj).not.toHaveProperty('event_type');
  });

  it('logs service_id when given', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let n = 0; n < 2; n++) {
      await send('POST', '/webhooks', {
        url: `https://example.com/webhook${n}`,
        event_types: ['incident.created'],
        service_id: svc,
      });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/webhooks?service_id=${svc}`);
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(2);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({ event: 'webhooks.listed', count: 2, service_id: svc });
    expect(logObj).not.toHaveProperty('paused');
    expect(logObj).not.toHaveProperty('event_type');
  });

  it('logs paused=false when given', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let n = 0; n < 2; n++) {
      await send('POST', '/webhooks', {
        url: `https://example.com/webhook${n}`,
        event_types: ['incident.created'],
        service_id: svc,
        paused: n === 0,
      });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/webhooks?paused=false');
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(1);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({ event: 'webhooks.listed', count: 1, paused: false });
    expect(logObj).not.toHaveProperty('service_id');
    expect(logObj).not.toHaveProperty('event_type');
  });

  it('logs paused=true when given', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    for (let n = 0; n < 2; n++) {
      await send('POST', '/webhooks', {
        url: `https://example.com/webhook${n}`,
        event_types: ['incident.created'],
        service_id: svc,
        paused: n === 0,
      });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/webhooks?paused=true');
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(1);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({ event: 'webhooks.listed', count: 1, paused: true });
    expect(logObj).not.toHaveProperty('service_id');
    expect(logObj).not.toHaveProperty('event_type');
  });

  it('logs event_type when given', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    await send('POST', '/webhooks', {
      url: 'https://example.com/webhook1',
      event_types: ['incident.created'],
      service_id: svc,
    });
    await send('POST', '/webhooks', {
      url: 'https://example.com/webhook2',
      event_types: ['incident.acknowledged', 'incident.resolved'],
      service_id: svc,
    });

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/webhooks?event_type=incident.created');
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(1);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({ event: 'webhooks.listed', count: 1, event_type: 'incident.created' });
    expect(logObj).not.toHaveProperty('service_id');
    expect(logObj).not.toHaveProperty('paused');
  });

  it('logs combined filters', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    await send('POST', '/webhooks', {
      url: 'https://example.com/webhook1',
      event_types: ['incident.created'],
      service_id: svc,
      paused: false,
    });
    await send('POST', '/webhooks', {
      url: 'https://example.com/webhook2',
      event_types: ['incident.created'],
      service_id: svc,
      paused: true,
    });
    await send('POST', '/webhooks', {
      url: 'https://example.com/webhook3',
      event_types: ['incident.acknowledged'],
      service_id: svc,
      paused: false,
    });

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/webhooks?service_id=${svc}&paused=false&event_type=incident.created`);
    expect(res.status).toBe(200);
    const webhooks = await json<unknown[]>(res);
    expect(webhooks).toHaveLength(1);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logObj = JSON.parse(String(listedCalls[0][0]));
    expect(logObj).toEqual({
      event: 'webhooks.listed',
      count: 1,
      service_id: svc,
      paused: false,
      event_type: 'incident.created',
    });
  });

  it('never logs webhook URLs', async () => {
    // Create service and webhooks
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    const url = 'https://very-distinctive-example.com/webhook/secret-path';
    await send('POST', '/webhooks', {
      url,
      event_types: ['incident.created'],
      service_id: svc,
    });

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', '/webhooks');
    expect(res.status).toBe(200);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(1);
    const logStr = String(listedCalls[0][0]);
    expect(logStr).not.toContain(url);
    expect(logStr).not.toContain('very-distinctive-example.com');
    expect(logStr).not.toContain('secret-path');
  });

  it('returns 400 and logs no webhooks.listed for invalid query', async () => {
    logSpy.mockClear();

    const res = await send('GET', '/webhooks?service_id=invalid');
    expect(res.status).toBe(400);

    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) => {
      const logStr = String(call[0]);
      return logStr.includes('"event":"webhooks.listed"');
    });
    expect(listedCalls).toHaveLength(0);
  });

  it('existing webhook tests still pass', async () => {
    // Create a webhook
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    const createRes = await send('POST', '/webhooks', {
      url: 'https://example.com/webhook',
      event_types: ['incident.created'],
      service_id: svc,
    });
    expect(createRes.status).toBe(201);
    const webhook = await json<{ id: number }>(createRes);
    expect(webhook.id).toBeGreaterThan(0);

    // Get single webhook
    const getRes = await send('GET', `/webhooks/${webhook.id}`);
    expect(getRes.status).toBe(200);
    const single = await json<{ id: number }>(getRes);
    expect(single.id).toBe(webhook.id);

    // Update webhook
    const updateRes = await send('PATCH', `/webhooks/${webhook.id}`, {
      url: 'https://example.com/webhook-updated',
    });
    expect(updateRes.status).toBe(200);

    // List webhooks
    const listRes = await send('GET', '/webhooks');
    expect(listRes.status).toBe(200);
    const list = await json<unknown[]>(listRes);
    expect(list.length).toBeGreaterThan(0);

    // Delete webhook
    const deleteRes = await send('DELETE', `/webhooks/${webhook.id}`);
    expect(deleteRes.status).toBe(204);
  });
});
