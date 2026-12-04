import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import type { ActionItemSummaryRow } from '../src/reports.js';

let app: Hono;
let db: Db;
let pm: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;
const add = async (owner: string, due: string) =>
  json<{ id: number }>(await send('POST', `/postmortems/${pm}/action-items`, { title: 'item', owner_email: owner, due_date: due }));
const summary = async () => json<ActionItemSummaryRow[]>(await send('GET', '/action-items/summary'));

beforeEach(async () => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => new Date('2026-06-15T12:00:00Z') });
  const svc = (await json<{ id: number }>(await send('POST', '/services', { name: 'checkout', owner_team: 'platform' }))).id;
  const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
  await send('POST', `/incidents/${inc}/acknowledge`);
  await send('POST', `/incidents/${inc}/resolve`);
  pm = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
});

describe('GET /action-items/summary', () => {
  it('returns [] when there are none', async () => {
    const res = await send('GET', '/action-items/summary');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('counts open, overdue and done per owner; overdue is a subset of open', async () => {
    await add('ann@example.io', '2026-06-01');
    await add('ann@example.io', '2026-07-01');
    const d = await add('ann@example.io', '2026-06-01');
    await send('PATCH', `/action-items/${d.id}`, { status: 'done' });
    expect(await summary()).toEqual([{ owner_email: 'ann@example.io', open: 2, overdue: 1, done: 1 }]);
  });

  it('due today is not overdue, yesterday is', async () => {
    await add('ann@example.io', '2026-06-15');
    await add('bob@example.io', '2026-06-14');
    expect(await summary()).toEqual([
      { owner_email: 'bob@example.io', open: 1, overdue: 1, done: 0 },
      { owner_email: 'ann@example.io', open: 1, overdue: 0, done: 0 },
    ]);
  });

  it('folds case and whitespace into one owner', async () => {
    await add('Ann@Example.io', '2026-07-01');
    await add('ann@example.io', '2026-07-01');
    expect(await summary()).toEqual([{ owner_email: 'ann@example.io', open: 2, overdue: 0, done: 0 }]);
  });

  it('orders by overdue desc, then owner_email asc', async () => {
    await add('zed@example.io', '2026-06-01');
    await add('bob@example.io', '2026-06-01');
    await add('amy@example.io', '2026-07-01');
    await add('cat@example.io', '2026-06-01');
    await add('cat@example.io', '2026-06-02');
    expect((await summary()).map((r) => r.owner_email)).toEqual([
      'cat@example.io',
      'bob@example.io',
      'zed@example.io',
      'amy@example.io',
    ]);
  });

  it('reflects status changes', async () => {
    const a = await add('ann@example.io', '2026-06-01');
    await send('PATCH', `/action-items/${a.id}`, { status: 'done' });
    expect(await summary()).toEqual([{ owner_email: 'ann@example.io', open: 0, overdue: 0, done: 1 }]);
    await send('PATCH', `/action-items/${a.id}`, { status: 'open' });
    expect(await summary()).toEqual([{ owner_email: 'ann@example.io', open: 1, overdue: 1, done: 0 }]);
  });
});

describe('GET /action-items/summary?by=owner', () => {
  type ByOwner = { summary: ActionItemSummaryRow[]; byOwner: { owner: string; open: number; done: number }[] };
  const byOwner = () => send('GET', '/action-items/summary?by=owner');

  it('returns empty envelope when there are none', async () => {
    const res = await byOwner();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ summary: [], byOwner: [] });
  });

  it('sorts by open desc, ties by owner asc; done-only owners have open 0', async () => {
    await add('zed@example.io', '2026-07-01');
    await add('bob@example.io', '2026-07-01');
    await add('ann@example.io', '2026-07-01');
    await add('ann@example.io', '2026-07-01');
    const d = await add('cy@example.io', '2026-07-01');
    await send('PATCH', `/action-items/${d.id}`, { status: 'done' });
    const body = await json<ByOwner>(await byOwner());
    expect(body.byOwner).toEqual([
      { owner: 'ann@example.io', open: 2, done: 0 },
      { owner: 'bob@example.io', open: 1, done: 0 },
      { owner: 'zed@example.io', open: 1, done: 0 },
      { owner: 'cy@example.io', open: 0, done: 1 },
    ]);
    expect(body.summary).toEqual(await summary());
  });

  it('folds case variants into one owner', async () => {
    await add('ann@example.io', '2026-07-01');
    await add('ANN@Example.io', '2026-07-01');
    const body = await json<ByOwner>(await byOwner());
    expect(body.byOwner).toEqual([{ owner: 'ann@example.io', open: 2, done: 0 }]);
  });

  it.each(['team', '', 'Owner'])('rejects by=%s with 400', async (v) => {
    const res = await send('GET', `/action-items/summary?by=${v}`);
    expect(res.status).toBe(400);
    expect(await json<{ error: string }>(res)).toHaveProperty('error');
  });
});

describe('GET /action-items/summary Cache-Control', () => {
  it('is no-store on a 200', async () => {
    const res = await send('GET', '/action-items/summary');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a 200 with by=owner', async () => {
    const res = await send('GET', '/action-items/summary?by=owner');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is no-store on a validation 400', async () => {
    const res = await send('GET', '/action-items/summary?by=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is not set on GET /action-items', async () => {
    const res = await send('GET', '/action-items');
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
