import { beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('GET /action-items/summary unknown query parameters', () => {
  it('rejects an unknown key with the uniform 400 naming it', async () => {
    const res = await send('GET', '/action-items/summary?ower=x');
    expect(res.status).toBe(400);
    const body = await json<{ error: string; issues: { code: string; keys: string[] }[] }>(res);
    expect(body.error).toBe('invalid request');
    expect(body.issues[0]).toMatchObject({ code: 'unrecognized_keys', keys: ['ower'] });
  });

  it.each(['by=owner&bogus=1', 'service_id=1&bogus=1'])('rejects an unknown key beside known ones: %s', async (q) => {
    expect((await send('GET', `/action-items/summary?${q}`)).status).toBe(400);
  });

  it.each(['', '?by=owner', '?service_id=1', '?by=owner&service_id=1'])('still accepts known parameters %j', async (q) => {
    expect((await send('GET', `/action-items/summary${q}`)).status).toBe(200);
  });

  it('is no-store on the unknown-key 400', async () => {
    const res = await send('GET', '/action-items/summary?ower=x');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('logs the rejected key', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    await send('GET', '/action-items/summary?ower=x');
    expect(spy).toHaveBeenCalledWith('action_items.summary_rejected reason=unknown_query_param param="ower"');
    spy.mockRestore();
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
});

describe('GET /action-items/summary?service_id=', () => {
  type ByOwner = { summary: ActionItemSummaryRow[]; byOwner: { owner: string; open: number; done: number }[] };
  let svcA: number;
  let svcB: number;
  let pmB: number;

  const mkService = async (name: string) => {
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: 'platform' }))).id;
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    const p = (await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id;
    return { svc, pm: p };
  };
  const addTo = (p: number, owner: string, due: string) =>
    send('POST', `/postmortems/${p}/action-items`, { title: 'item', owner_email: owner, due_date: due });

  beforeEach(async () => {
    svcA = 1; // the outer fixture's service owns `pm`
    const b = await mkService('billing');
    svcB = b.svc;
    pmB = b.pm;
    await add('Ann@Example.io', '2026-06-01');
    const d = await add('ann@example.io', '2026-06-01');
    await send('PATCH', `/action-items/${d.id}`, { status: 'done' });
    await add('ann@example.io', '2026-07-01');
    await addTo(pmB, 'bob@example.io', '2026-06-01');
    await addTo(pmB, 'ann@example.io', '2026-06-01');
  });

  it('counts only the filtered service, without owners that appear only elsewhere', async () => {
    const res = await send('GET', `/action-items/summary?service_id=${svcA}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ owner_email: 'ann@example.io', open: 2, overdue: 1, done: 1 }]);
    expect(await json<ActionItemSummaryRow[]>(await send('GET', `/action-items/summary?service_id=${svcB}`))).toEqual([
      { owner_email: 'ann@example.io', open: 1, overdue: 1, done: 0 },
      { owner_email: 'bob@example.io', open: 1, overdue: 1, done: 0 },
    ]);
  });

  it('without the filter still covers every service', async () => {
    expect(await summary()).toEqual([
      { owner_email: 'ann@example.io', open: 3, overdue: 2, done: 1 },
      { owner_email: 'bob@example.io', open: 1, overdue: 1, done: 0 },
    ]);
  });

  it('works with by=owner', async () => {
    const body = await json<ByOwner>(await send('GET', `/action-items/summary?by=owner&service_id=${svcA}`));
    expect(body.summary).toEqual([{ owner_email: 'ann@example.io', open: 2, overdue: 1, done: 1 }]);
    expect(body.byOwner).toEqual([{ owner: 'ann@example.io', open: 2, done: 1 }]);
  });

  it('returns 200 [] for an unknown service', async () => {
    const res = await send('GET', '/action-items/summary?service_id=999');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it.each(['abc', '0', '-1', '1.5'])('rejects service_id=%s with 400', async (v) => {
    expect((await send('GET', `/action-items/summary?service_id=${v}`)).status).toBe(400);
  });

  it('rejects a repeated query key with 400 and logs it', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const res = await send('GET', '/action-items/summary?service_id=1&service_id=2');
    expect(res.status).toBe(400);
    expect(spy).toHaveBeenCalledWith('action_items.summary_rejected reason=repeated_param param="service_id"');
    spy.mockRestore();
  });

  it('logs service_id on the summary line', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await send('GET', `/action-items/summary?service_id=${svcA}`);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining(`service_id=${svcA}`));
    spy.mockRestore();
  });
});
