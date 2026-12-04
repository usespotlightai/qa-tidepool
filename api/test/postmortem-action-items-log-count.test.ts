import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /postmortems/:id/action-items log count', () => {
  it('logs count=0 total=0 for empty list', async () => {
    // Create service, incident, and postmortem
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/postmortems/${pm}/action-items`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(0);

    // Filter for the postmortem_action_items.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem_action_items.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    expect(String(listedCalls[0][0])).toMatch(/count=0 total=0$/);
  });

  it('logs count=3 total=3 for non-empty list', async () => {
    // Create service, incident, postmortem, and action items
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
    for (const due of ['2026-07-03', '2026-07-01', '2026-07-02']) {
      await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: due });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/postmortems/${pm}/action-items`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(3);

    // Filter for the postmortem_action_items.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem_action_items.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    const logLine = String(listedCalls[0][0]);
    expect(logLine).toMatch(/postmortem_id=\d+ /);
    expect(logLine).toMatch(/count=3 total=3$/);
  });

  it('logs count=2 total=3 with limit=2', async () => {
    // Create service, incident, postmortem, and action items
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
    for (const due of ['2026-07-03', '2026-07-01', '2026-07-02']) {
      await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: 'ann@example.io', due_date: due });
    }

    // Clear previous log calls from setup
    logSpy.mockClear();

    const res = await send('GET', `/postmortems/${pm}/action-items?limit=2`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(2);

    // Filter for the postmortem_action_items.listed log
    const listedCalls = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('postmortem_action_items.listed'),
    );
    expect(listedCalls).toHaveLength(1);
    const logLine = String(listedCalls[0][0]);
    expect(logLine).toMatch(/postmortem_id=\d+ /);
    expect(logLine).toMatch(/count=2 total=3$/);
  });
});
