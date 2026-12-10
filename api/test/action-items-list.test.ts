import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type ActionItemListRow, type Db } from '../src/db.js';

let app: Hono;
let db: Db;
let clock: Date;
const pms: number[] = [];

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(res: Response) => (await res.json()) as T;

const add = async (pmIdx: number, due: string, over: Record<string, unknown> = {}) => {
  const res = await send('POST', `/postmortems/${pms[pmIdx]}/action-items`, {
    title: 'item',
    owner_email: 'ann@example.io',
    due_date: due,
    ...over,
  });
  return json<{ id: number }>(res);
};
const list = async (qs = '') => json<ActionItemListRow[]>(await send('GET', `/action-items${qs}`));
const ids = async (qs = '') => (await list(qs)).map((i) => i.id);

beforeEach(async () => {
  db = openDb(':memory:');
  clock = new Date('2026-06-15T12:00:00Z');
  app = createApp(db, { now: () => clock });
  pms.length = 0;
  for (const name of ['checkout', 'search', 'auth']) {
    const svc = (await json<{ id: number }>(await send('POST', '/services', { name, owner_team: 'platform' }))).id;
    const inc = (await json<{ id: number }>(await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV1' }))).id;
    await send('POST', `/incidents/${inc}/acknowledge`);
    await send('POST', `/incidents/${inc}/resolve`);
    pms.push((await json<{ id: number }>(await send('POST', `/incidents/${inc}/postmortem`))).id);
  }
});

describe('GET /action-items', () => {
  it('returns [] when there are none', async () => {
    expect(await list()).toEqual([]);
  });

  it('joins postmortem, incident and service fields across services', async () => {
    const a = await add(0, '2026-07-01');
    const b = await add(1, '2026-07-02');
    const items = await list();
    expect(items.map((i) => i.id)).toEqual([a.id, b.id]);
    expect(items[0]).toMatchObject({ postmortem_id: pms[0], incident_id: 1, service_id: 1, service_name: 'checkout', overdue: false });
    expect(items[1]).toMatchObject({ postmortem_id: pms[1], incident_id: 2, service_id: 2, service_name: 'search' });
  });

  it('boundary: due today is not overdue, yesterday is', async () => {
    const today = await add(0, '2026-06-15');
    const yest = await add(0, '2026-06-14');
    const items = await list();
    expect(items.find((i) => i.id === today.id)?.overdue).toBe(false);
    expect(items.find((i) => i.id === yest.id)?.overdue).toBe(true);
    expect(await ids('?overdue=true')).toEqual([yest.id]);
  });

  it('uses the UTC day at both ends and rolls over with the clock', async () => {
    const it1 = await add(0, '2026-06-15');
    clock = new Date('2026-06-15T23:59:59Z');
    expect((await list())[0]?.overdue).toBe(false);
    clock = new Date('2026-06-16T00:00:00Z');
    expect((await list())[0]?.overdue).toBe(true);
    expect(await ids('?overdue=true')).toEqual([it1.id]);
  });

  it('done items are never overdue', async () => {
    const done = await add(0, '2026-01-01');
    await send('PATCH', `/action-items/${done.id}`, { status: 'done' });
    expect((await list())[0]?.overdue).toBe(false);
    expect(await list('?overdue=true')).toEqual([]);
    expect(await list('?overdue=true&status=done')).toEqual([]);
    expect(await ids('?overdue=false')).toEqual([done.id]);
  });

  it('overdue=true and overdue=false partition the items', async () => {
    const late = await add(0, '2026-06-01');
    const today = await add(1, '2026-06-15');
    const future = await add(2, '2026-12-01');
    expect(await ids('?overdue=true')).toEqual([late.id]);
    expect(await ids('?overdue=false')).toEqual([today.id, future.id]);
  });

  it('filters by status', async () => {
    const open = await add(0, '2026-07-01');
    const done = await add(1, '2026-07-02');
    await send('PATCH', `/action-items/${done.id}`, { status: 'done' });
    expect(await ids('?status=open')).toEqual([open.id]);
    expect(await ids('?status=done')).toEqual([done.id]);
  });

  it('filters by owner, case-insensitively and trimmed', async () => {
    const ann = await add(0, '2026-07-01', { owner_email: 'Ann@Example.io' });
    await add(1, '2026-07-02', { owner_email: 'bob@example.io' });
    expect(await ids('?owner=ann@example.io')).toEqual([ann.id]);
    expect(await ids('?owner=%20ANN@EXAMPLE.IO%20')).toEqual([ann.id]);
    expect(await list('?owner=carl@example.io')).toEqual([]);
  });

  it('filters by service_id; unknown service gives []', async () => {
    await add(0, '2026-07-01');
    const s2 = await add(1, '2026-07-02');
    expect(await ids('?service_id=2')).toEqual([s2.id]);
    expect(await list('?service_id=99')).toEqual([]);
  });

  it('combines filters', async () => {
    const a = await add(0, '2026-06-01', { owner_email: 'ann@example.io' });
    await add(1, '2026-06-02', { owner_email: 'ann@example.io' });
    await add(0, '2026-06-03', { owner_email: 'bob@example.io' });
    await add(0, '2026-08-01', { owner_email: 'ann@example.io' });
    expect(await ids('?overdue=true&service_id=1&owner=ANN@example.io&status=open')).toEqual([a.id]);
  });

  it('orders by due_date then id; most overdue first', async () => {
    const c = await add(0, '2026-06-10');
    const a = await add(1, '2026-06-01');
    const b = await add(2, '2026-06-10');
    expect(await ids('?overdue=true')).toEqual([a.id, c.id, b.id]);
  });

  it.each(['?overdue=yes', '?overdue=', '?status=closed', '?service_id=abc', '?service_id=0', '?owner=', '?owner=%20%20'])(
    '400 on %s',
    async (qs) => {
      expect((await send('GET', `/action-items${qs}`)).status).toBe(400);
    },
  );

  it.each(['closed', 'OPEN', 'Done'])('400 on ?status=%s names the allowed statuses', async (status) => {
    const res = await send('GET', `/action-items?status=${status}`);
    expect(res.status).toBe(400);
    const body = await json<{ error: string; issues: { path: (string | number)[]; message: string }[] }>(res);
    expect(body.error).toBe('invalid request');
    const issue = body.issues.find((i) => i.path[0] === 'status');
    expect(issue).toBeDefined();
    expect(issue?.message).toContain('open');
    expect(issue?.message).toContain('done');
  });

  it('does not list items of a deleted postmortem', async () => {
    await add(0, '2026-07-01');
    db.prepare('DELETE FROM postmortems WHERE id = ?').run(pms[0]);
    expect(await list()).toEqual([]);
  });

  describe('?limit=', () => {
    beforeEach(async () => {
      await add(0, '2026-07-03');
      await add(1, '2026-07-01');
      await add(2, '2026-07-02');
    });

    it('limit=1 returns only the earliest-due item', async () => {
      const items = await list('?limit=1');
      expect(items.map((i) => i.due_date)).toEqual(['2026-07-01']);
    });

    it('limit=100 returns every item', async () => {
      const res = await send('GET', '/action-items?limit=100');
      expect(res.status).toBe(200);
      expect(await json<unknown[]>(res)).toHaveLength(3);
    });

    it('without limit returns the full list', async () => {
      expect(await list()).toHaveLength(3);
    });

    it.each(['0', '101', 'abc', '1.5', ''])('400 on ?limit=%s naming the bounds', async (v) => {
      const res = await send('GET', `/action-items?limit=${v}`);
      expect(res.status).toBe(400);
      const body = await json<{ error: string; issues: { path: (string | number)[]; message: string }[] }>(res);
      expect(body.error).toBe('invalid request');
      const issue = body.issues.find((i) => i.path[0] === 'limit');
      expect(issue?.message).toContain('1');
      expect(issue?.message).toContain('100');
    });

    it('applies after the overdue=false filter', async () => {
      await add(0, '2026-01-01');
      const items = await list('?overdue=false&limit=2');
      expect(items.map((i) => i.due_date)).toEqual(['2026-07-01', '2026-07-02']);
    });

    it('X-Total-Count stays the count before limit', async () => {
      const res = await send('GET', '/action-items?limit=1');
      expect(res.headers.get('X-Total-Count')).toBe('3');
    });

    it('combines with status and owner', async () => {
      expect(await list('?status=open&owner=ANN@example.io&limit=2')).toHaveLength(2);
      expect(await list('?status=done&limit=2')).toEqual([]);
    });
  });

  describe('since', () => {
    it('returns items created at or after since, inclusive', async () => {
      const a = await add(0, '2026-07-01');
      clock = new Date('2026-06-15T13:00:00.000Z');
      const b = await add(0, '2026-07-02');
      clock = new Date('2026-06-15T14:00:00.000Z');
      const c = await add(1, '2026-07-03');
      expect(await ids('?since=2026-06-15T13:00:00.000Z')).toEqual([b.id, c.id]);
      expect(await ids('?since=2026-06-15T13:00:00.001Z')).toEqual([c.id]);
      expect(await ids('?since=2026-06-15T12:59:59.999Z')).toEqual([b.id, c.id]);
      expect(await ids('?since=2026-06-15T12:00:00Z')).toEqual([a.id, b.id, c.id]);
    });

    it('normalises offsets to UTC', async () => {
      const a = await add(0, '2026-07-01');
      clock = new Date('2026-06-15T13:00:00Z');
      const b = await add(0, '2026-07-02');
      expect(await ids('?since=2026-06-15T15:00:00%2B02:00')).toEqual([b.id]);
      expect(await ids('?since=2026-06-15T14:00:00%2B02:00')).toEqual([a.id, b.id]);
    });

    it('combines with status, owner and overdue', async () => {
      await add(0, '2026-06-01', { owner_email: 'bob@example.io' });
      clock = new Date('2026-06-15T13:00:00Z');
      const b = await add(0, '2026-06-01');
      const c = await add(1, '2026-08-01');
      await send('PATCH', `/action-items/${c.id}`, { status: 'done' });
      const since = 'since=2026-06-15T13:00:00Z';
      expect(await ids(`?${since}&overdue=true`)).toEqual([b.id]);
      expect(await ids(`?${since}&status=done`)).toEqual([c.id]);
      expect(await ids(`?${since}&owner=bob@example.io`)).toEqual([]);
    });

    it('returns [] when since is after every item', async () => {
      await add(0, '2026-07-01');
      expect(await list('?since=2027-01-01T00:00:00Z')).toEqual([]);
    });

    it.each(['garbage', '2026-06-15', '2026-06-15T10:00:00', '', '2026-13-45T00:00:00Z'])('400 naming since for %j', async (v) => {
      const res = await send('GET', `/action-items?since=${v}`);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('since');
    });
  });
});

describe('GET /postmortems/:id/action-items X-Total-Count', () => {
  const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });

  it('is "0" on an empty list', async () => {
    const res = await get(`/postmortems/${pms[0]}/action-items`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('X-Total-Count')).toBe('0');
  });

  it('equals the list length on a non-empty list', async () => {
    await add(0, '2026-07-01');
    await add(0, '2026-07-02');
    await add(0, '2026-07-03');
    const res = await get(`/postmortems/${pms[0]}/action-items`);
    const body = (await res.json()) as unknown[];
    expect(body).toHaveLength(3);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('counts the list after the since filter', async () => {
    await add(0, '2026-07-01');
    clock = new Date('2026-06-16T12:00:00Z');
    await add(0, '2026-07-02');
    const res = await get(`/postmortems/${pms[0]}/action-items?since=2026-06-16T00:00:00Z`);
    expect(((await res.json()) as unknown[]).length).toBe(1);
    expect(res.headers.get('X-Total-Count')).toBe('1');
  });

  it('is present on 304', async () => {
    await add(0, '2026-07-01');
    const first = await get(`/postmortems/${pms[0]}/action-items`);
    const res = await get(`/postmortems/${pms[0]}/action-items`, { 'if-none-match': first.headers.get('ETag') ?? '' });
    expect(res.status).toBe(304);
    expect(res.headers.get('X-Total-Count')).toBe('1');
  });

  it('counts before limit: limit=2 on 3 items returns 2 items and "3"', async () => {
    await add(0, '2026-07-01');
    await add(0, '2026-07-02');
    await add(0, '2026-07-03');
    const res = await get(`/postmortems/${pms[0]}/action-items?limit=2`);
    expect(((await res.json()) as unknown[]).length).toBe(2);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('counts after since but before limit', async () => {
    await add(0, '2026-07-01');
    clock = new Date('2026-06-16T12:00:00Z');
    await add(0, '2026-07-02');
    await add(0, '2026-07-03');
    await add(0, '2026-07-04');
    const res = await get(`/postmortems/${pms[0]}/action-items?since=2026-06-16T00:00:00Z&limit=2`);
    expect(((await res.json()) as unknown[]).length).toBe(2);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('carries the full count on 304 with limit', async () => {
    await add(0, '2026-07-01');
    await add(0, '2026-07-02');
    await add(0, '2026-07-03');
    const url = `/postmortems/${pms[0]}/action-items?limit=1`;
    const first = await get(url);
    const res = await get(url, { 'if-none-match': first.headers.get('ETag') ?? '' });
    expect(res.status).toBe(304);
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  describe('due_before', () => {
    it('is strictly before, includes done items, and status=open excludes them', async () => {
      const a = await add(0, '2026-06-21');
      const b = await add(0, '2026-06-22');
      await add(0, '2026-06-23');
      await send('PATCH', `/action-items/${a.id}`, { status: 'done' });
      expect(await ids('?due_before=2026-06-22')).toEqual([a.id]);
      expect(await ids('?due_before=2026-06-22&status=open')).toEqual([]);
      expect(await ids('?due_before=2026-06-23&status=open')).toEqual([b.id]);
    });

    it('combines with overdue, owner and service_id', async () => {
      const a = await add(0, '2026-06-10');
      const b = await add(1, '2026-06-12', { owner_email: 'bob@example.io' });
      const c = await add(0, '2026-06-20');
      expect(await ids('?due_before=2026-06-11&overdue=true')).toEqual([a.id]);
      expect(await ids('?due_before=2026-06-30&overdue=true')).toEqual([a.id, b.id]);
      expect(await ids('?due_before=2026-06-30&overdue=false')).toEqual([c.id]);
      expect(await ids('?due_before=2026-06-30&owner=bob@example.io')).toEqual([b.id]);
      expect(await ids(`?due_before=2026-06-30&service_id=${(await list()).find((i) => i.id === c.id)!.service_id}`)).toEqual([a.id, c.id]);
    });

    it('computes X-Total-Count, limit and offset after the filter', async () => {
      const a = await add(0, '2026-06-01');
      const b = await add(0, '2026-06-02');
      await add(0, '2026-06-03');
      const res = await send('GET', '/action-items?due_before=2026-06-03&limit=1&offset=1');
      expect(res.headers.get('X-Total-Count')).toBe('2');
      expect((await json<{ id: number }[]>(res)).map((i) => i.id)).toEqual([b.id]);
      expect(a.id).toBeLessThan(b.id);
    });

    it.each(['2026-02-30', '2026-6-1', 'tomorrow', ''])('400 naming due_before for %j, no ETag', async (v) => {
      const res = await send('GET', `/action-items?due_before=${v}`);
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('due_before');
      expect(res.headers.get('ETag')).toBeNull();
    });

    it('400 when repeated, no ETag', async () => {
      const res = await send('GET', '/action-items?due_before=2026-06-01&due_before=2026-06-02');
      expect(res.status).toBe(400);
      expect(res.headers.get('ETag')).toBeNull();
    });

    it('still answers 304 on a matching If-None-Match', async () => {
      await add(0, '2026-06-01');
      const first = await send('GET', '/action-items?due_before=2026-06-03');
      const etag = first.headers.get('ETag')!;
      const res = await app.request('/action-items?due_before=2026-06-03', { headers: { 'if-none-match': etag } });
      expect(res.status).toBe(304);
    });
  });

  it('is absent on 404 and 400', async () => {
    const nf = await get('/postmortems/9999/action-items');
    expect(nf.status).toBe(404);
    expect(nf.headers.get('X-Total-Count')).toBeNull();
    const bad = await get(`/postmortems/${pms[0]}/action-items?since=nope`);
    expect(bad.status).toBe(400);
    expect(bad.headers.get('X-Total-Count')).toBeNull();
  });
});

describe('GET /action-items X-Total-Count', () => {
  it('is 0 on an empty list', async () => {
    const res = await send('GET', '/action-items');
    expect(res.headers.get('X-Total-Count')).toBe('0');
    expect(await res.json()).toEqual([]);
  });

  it('counts all items', async () => {
    await add(0, '2026-07-01');
    await add(1, '2026-07-02');
    await add(2, '2026-07-03');
    const res = await send('GET', '/action-items');
    expect(res.headers.get('X-Total-Count')).toBe('3');
  });

  it('counts only filtered items', async () => {
    const a = await add(0, '2026-07-01');
    await add(1, '2026-07-02');
    await send('PATCH', `/action-items/${a.id}`, { status: 'done' });
    const res = await send('GET', '/action-items?status=done');
    expect(res.headers.get('X-Total-Count')).toBe('1');
  });

  it('is absent on 400', async () => {
    const res = await send('GET', '/action-items?status=bogus');
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Total-Count')).toBeNull();
  });
});
