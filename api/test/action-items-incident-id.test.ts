import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let app: Hono;
let logSpy: ReturnType<typeof vi.spyOn>;
let incA: number;
let incB: number;
let incNoPm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const seed = async (name: string, items: { due: string }[], withPm = true) => {
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: 'Alpha' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  if (!withPm) return inc;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  const pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
  for (const it of items) {
    await send('POST', `/postmortems/${pm}/action-items`, { title: `${name} item`, owner_email: 'ann@example.io', due_date: it.due });
  }
  return inc;
};

beforeEach(async () => {
  app = createApp(openDb(':memory:'), { now: () => new Date('2026-06-15T12:00:00Z') });
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  incA = await seed('checkout', [{ due: '2026-06-01' }, { due: '2026-07-01' }, { due: '2026-07-02' }]);
  incB = await seed('search', [{ due: '2026-06-02' }]);
  incNoPm = await seed('billing', [], false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /action-items?incident_id=', () => {
  it('returns only items of that incident', async () => {
    const res = await send('GET', `/action-items?incident_id=${incA}`);
    expect(res.status).toBe(200);
    const items = await json<{ incident_id: number }[]>(res);
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.incident_id === incA)).toBe(true);
    expect(res.headers.get('X-Total-Count')).toBe('3');
    const other = await json<{ incident_id: number }[]>(await send('GET', `/action-items?incident_id=${incB}`));
    expect(other).toHaveLength(1);
  });

  it('returns 200 [] for an unknown incident and one without a postmortem', async () => {
    for (const id of [9999, incNoPm]) {
      const res = await send('GET', `/action-items?incident_id=${id}`);
      expect(res.status).toBe(200);
      expect(await json<unknown[]>(res)).toEqual([]);
      expect(res.headers.get('X-Total-Count')).toBe('0');
    }
  });

  it('combines with other filters; X-Total-Count is pre-limit', async () => {
    const res = await send('GET', `/action-items?incident_id=${incA}&status=open&limit=1`);
    expect(await json<unknown[]>(res)).toHaveLength(1);
    expect(res.headers.get('X-Total-Count')).toBe('3');
    const none = await send('GET', `/action-items?incident_id=${incA}&status=done`);
    expect(await json<unknown[]>(none)).toEqual([]);
  });

  it('rejects invalid and repeated incident_id with 400', async () => {
    for (const q of ['incident_id=0', 'incident_id=-1', 'incident_id=abc', 'incident_id=1.5', 'incident_id=', `incident_id=${incA}&incident_id=${incB}`]) {
      expect((await send('GET', `/action-items?${q}`)).status).toBe(400);
    }
  });

  it('logs incident_id', async () => {
    await send('GET', `/action-items?incident_id=${incA}`);
    expect(logSpy.mock.calls.some((c: unknown[]) => String(c[0]).includes(`incident_id=${incA} `))).toBe(true);
  });
});
