import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let infoSpy: ReturnType<typeof vi.spyOn>;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const makeIncident = async (): Promise<number> => {
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = await json<{ id: number }>(
    await send('POST', '/incidents', { service_id: svc, title: 'incident', severity: 'SEV1' }),
  );
  return inc.id;
};

const listCalls = () =>
  infoSpy.mock.calls.filter((call: unknown[]) => String(call[0]).startsWith('incident.timeline_list '));

beforeEach(() => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /incidents/:id/timeline log count', () => {
  it('logs count=0 for an empty timeline', async () => {
    const id = await makeIncident();
    infoSpy.mockClear();
    const res = await send('GET', `/incidents/${id}/timeline`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(0);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(new RegExp(`^incident\\.timeline_list incident_id=${id} count=0 ms=\\d+$`));
  });

  it('logs the number of entries for a non-empty timeline', async () => {
    const id = await makeIncident();
    for (let i = 0; i < 3; i++) await send('POST', `/incidents/${id}/timeline`, { body: `note ${i}` });
    infoSpy.mockClear();
    const res = await send('GET', `/incidents/${id}/timeline`);
    expect(res.status).toBe(200);
    const items = await json<unknown[]>(res);
    expect(items).toHaveLength(3);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ count=3 ms=\d+$/);
  });

  it('logs the returned count when limit applies', async () => {
    const id = await makeIncident();
    for (let i = 0; i < 3; i++) await send('POST', `/incidents/${id}/timeline`, { body: `note ${i}` });
    infoSpy.mockClear();
    const res = await send('GET', `/incidents/${id}/timeline?limit=2`);
    expect(await json<unknown[]>(res)).toHaveLength(2);
    expect(listCalls()).toHaveLength(1);
    expect(String(listCalls()[0][0])).toMatch(/ count=2 ms=\d+$/);
  });
});
