import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let incId: number;
let svc: number;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db);
  svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'test', owner_team: 'platform' }))).id;
  incId = (await json<{ id: number }>(
    await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV3' }),
  )).id;
});

describe('PATCH /incidents/:id logging', () => {
  it('logs incident.updated when title and severity change', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    await send('PATCH', `/incidents/${incId}`, { title: 'new title', severity: 'SEV1' });
    expect(spy).toHaveBeenCalledWith(`incident.updated incident=${incId} fields=title,severity`);
    spy.mockRestore();
  });

  it('logs incident.updated with responder field when responder changes', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    await send('PATCH', `/incidents/${incId}`, { responder: 'alice' });
    expect(spy).toHaveBeenCalledWith(`incident.updated incident=${incId} fields=responder`);
    spy.mockRestore();
  });

  it('logs assignee change as responder field', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    await send('PATCH', `/incidents/${incId}`, { assignee: 'bob' });
    expect(spy).toHaveBeenCalledWith(`incident.updated incident=${incId} fields=responder`);
    spy.mockRestore();
  });

  it('logs both title and responder when both change', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    await send('PATCH', `/incidents/${incId}`, { title: 'updated', responder: 'charlie' });
    expect(spy).toHaveBeenCalledWith(`incident.updated incident=${incId} fields=title,responder`);
    spy.mockRestore();
  });

  it('does not log incident.updated for identical values (no-op patch)', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    // Patch with same title and severity
    await send('PATCH', `/incidents/${incId}`, { title: 'x', severity: 'SEV3' });
    const updatedCalls = spy.mock.calls.filter((call) => call[0]?.includes('incident.updated'));
    expect(updatedCalls).toHaveLength(0);
    spy.mockRestore();
  });

  it('does not log incident.updated on 400 (bad request)', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    const res = await send('PATCH', `/incidents/${incId}`, { severity: 'INVALID' });
    expect(res.status).toBe(400);
    const updatedCalls = spy.mock.calls.filter((call) => call[0]?.includes('incident.updated'));
    expect(updatedCalls).toHaveLength(0);
    spy.mockRestore();
  });

  it('does not log incident.updated on 404 (not found)', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    const res = await send('PATCH', '/incidents/9999', { title: 'new' });
    expect(res.status).toBe(404);
    const updatedCalls = spy.mock.calls.filter((call) => call[0]?.includes('incident.updated'));
    expect(updatedCalls).toHaveLength(0);
    spy.mockRestore();
  });

  it('never logs the title value in the log line', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    const longTitle = 'This is a very long and sensitive incident title that should never appear in the log';
    await send('PATCH', `/incidents/${incId}`, { title: longTitle });
    const updatedCalls = spy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].includes('incident.updated'));
    expect(updatedCalls).toHaveLength(1);
    const logLine = updatedCalls[0]?.[0];
    expect(logLine).toBeDefined();
    expect(logLine).not.toContain(longTitle);
    expect(logLine).toContain('fields=title');
    spy.mockRestore();
  });

  it('still emits incident.severity_changed when severity changes', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();
    await send('PATCH', `/incidents/${incId}`, { severity: 'SEV1' });
    const severityCalls = spy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].includes('incident.severity_changed'));
    expect(severityCalls).toHaveLength(1);
    const logLine = severityCalls[0]?.[0];
    expect(logLine).toBeDefined();
    expect(logLine).toContain(`incident=${incId}`);
    spy.mockRestore();
  });

  it('logs responder change when clearing responder with null', async () => {
    // First set a responder
    await send('PATCH', `/incidents/${incId}`, { responder: 'alice' });

    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();

    // Clear it with null
    await send('PATCH', `/incidents/${incId}`, { responder: null });
    expect(spy).toHaveBeenCalledWith(`incident.updated incident=${incId} fields=responder`);
    spy.mockRestore();
  });

  it('logs only the fields that actually changed', async () => {
    // First set a responder
    await send('PATCH', `/incidents/${incId}`, { responder: 'alice', severity: 'SEV2' });

    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    spy.mockClear();

    // Update only title, leaving responder and severity as-is
    await send('PATCH', `/incidents/${incId}`, { title: 'new title' });
    expect(spy).toHaveBeenCalledWith(`incident.updated incident=${incId} fields=title`);
    spy.mockRestore();
  });
});
