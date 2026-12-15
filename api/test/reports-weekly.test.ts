import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { parseRange } from '../src/reports.js';

type Item = {
  id: number;
  title: string;
  owner_email: string;
  due_date: string;
  overdue: boolean;
  incident_id: number;
  service_id: number;
  service_name: string;
};
type Body = {
  from: string;
  to: string;
  team: string | null;
  service_id: number | null;
  response_times: { services: unknown[]; teams: unknown[] };
  volume: { weeks: { total: number }[] };
  slo: { service_id: number; service_name: string; owner_team: string; slo_target: number; availability_percent: number; budget_remaining_seconds: number }[];
  action_items: { open_count: number; overdue_count: number; items: Item[] };
};

const NOW = new Date('2026-11-30T12:00:00.000Z');
let app: Hono;
let db: Db;
let a: number;
let b: number;
const pms: Record<number, number> = {};

const addService = (name: string, team: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, team).lastInsertRowid);

const addIncident = (serviceId: number, created: string, severity = 'SEV2', resolved: string | null = null): number =>
  Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, resolved_at)
         VALUES (?, 't', ?, 'triggered', ?, ?, ?)`,
      )
      .run(serviceId, severity, created, created, resolved).lastInsertRowid,
  );

const addItem = async (serviceId: number, due: string, status: 'open' | 'done' = 'open'): Promise<number> => {
  let pm = pms[serviceId];
  if (pm === undefined) {
    const created = await app.request('/incidents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ service_id: serviceId, title: 'x', severity: 'SEV2' }),
    });
    const inc = ((await created.json()) as { id: number }).id;
    await app.request(`/incidents/${inc}/acknowledge`, { method: 'POST' });
    await app.request(`/incidents/${inc}/resolve`, { method: 'POST' });
    const res = await app.request(`/incidents/${inc}/postmortem`, { method: 'POST' });
    pm = ((await res.json()) as { id: number }).id;
    pms[serviceId] = pm;
  }
  const res = await app.request(`/postmortems/${pm}/action-items`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'item', owner_email: 'ann@example.io', due_date: due }),
  });
  const id = ((await res.json()) as { id: number }).id;
  if (status === 'done') {
    await app.request(`/action-items/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'done' }),
    });
  }
  return id;
};

const get = async (path: string, query = ''): Promise<Response> => app.request(`${path}${query}`);
const ok = async <T = Body>(path: string, query = ''): Promise<T> => {
  const res = await get(path, query);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  for (const k of Object.keys(pms)) delete pms[Number(k)];
  a = addService('alpha', 'red');
  b = addService('beta', 'blue');
});

describe('GET /reports/weekly', () => {
  it('limits every section to ?service_id=', async () => {
    addIncident(a, '2026-11-25T00:00:00.000Z');
    addIncident(b, '2026-11-25T00:00:00.000Z');
    addIncident(b, '2026-11-26T00:00:00.000Z');
    await addItem(a, '2026-11-01');
    await addItem(b, '2026-12-30');
    const body = await ok('/reports/weekly', `?service_id=${b}`);
    expect(body.service_id).toBe(b);
    expect(body.slo.map((s) => s.service_id)).toEqual([b]);
    expect(body.volume.weeks.reduce((n, w) => n + w.total, 0)).toBe(3);
    expect(body.action_items.open_count).toBe(1);
    expect(body.action_items.overdue_count).toBe(0);
    expect(body.action_items.items.map((i) => i.service_id)).toEqual([b]);
    const range = '&from=2026-11-23T12:00:00.000Z&to=2026-11-30T12:00:00.000Z';
    const vol = await ok<{ weeks: unknown[] }>('/reports/volume', `?service_id=${b}${range}`);
    expect(body.volume.weeks).toEqual(vol.weeks);
    const rt = await ok<{ services: unknown[] }>('/reports/response-times', `?service_id=${b}${range}`);
    expect(body.response_times.services).toEqual(rt.services);
  });

  it('404s naming an unknown service and 400s a bad service_id', async () => {
    const res = await get('/reports/weekly', '?service_id=9999');
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('service 9999 not found');
    for (const v of ['0', '-1', 'abc', '1.5']) {
      const r = await get('/reports/weekly', `?service_id=${v}`);
      expect(r.status).toBe(400);
      expect(JSON.stringify(await r.json())).toContain('service_id');
    }
  });

  it('combines service_id with team and keeps an empty or archived service a 200', async () => {
    const mismatch = await ok('/reports/weekly', `?service_id=${a}&team=blue`);
    expect(mismatch.slo).toEqual([]);
    expect((await ok('/reports/weekly', `?service_id=${a}&team=red`)).slo.map((s) => s.service_id)).toEqual([a]);
    const empty = await ok('/reports/weekly', `?service_id=${a}`);
    expect(empty.action_items).toEqual({ open_count: 0, overdue_count: 0, items: [] });
    db.prepare("UPDATE services SET archived_at = '2026-11-01T00:00:00.000Z' WHERE id = ?").run(a);
    expect((await ok('/reports/weekly', `?service_id=${a}`)).slo.map((s) => s.service_id)).toEqual([a]);
  });

  it('returns the combined shape with defaults from the injected clock', async () => {
    const body = await ok('/reports/weekly');
    expect(Object.keys(body).sort()).toEqual(
      ['action_items', 'from', 'response_times', 'service_id', 'slo', 'team', 'to', 'volume'].sort(),
    );
    expect(body.team).toBeNull();
    expect(body.to).toBe('2026-11-30T12:00:00.000Z');
    expect(body.from).toBe('2026-11-23T12:00:00.000Z');
    expect(body.slo.map((s) => s.service_id)).toEqual([a, b]);
    expect(body.slo[0]).toEqual({
      service_id: a,
      service_name: 'alpha',
      owner_team: 'red',
      slo_target: expect.any(Number),
      availability_percent: 100,
      budget_remaining_seconds: expect.any(Number),
    });
    expect(body.action_items).toEqual({ open_count: 0, overdue_count: 0, items: [] });
  });

  it('rejects from after to, bad datetimes and an empty team', async () => {
    expect((await get('/reports/weekly', '?from=2026-11-30T00:00:00Z&to=2026-11-29T00:00:00Z')).status).toBe(400);
    expect((await get('/reports/weekly', '?from=yesterday')).status).toBe(400);
    expect((await get('/reports/weekly', '?team=')).status).toBe(400);
  });

  it('resolves ?week= to the UTC Monday..Sunday range and counts edge incidents', async () => {
    addIncident(a, '2026-11-29T23:59:59.999Z');
    addIncident(a, '2026-11-30T00:00:00.000Z');
    addIncident(a, '2026-12-06T23:59:59.999Z');
    addIncident(a, '2026-12-07T00:00:00.000Z');
    const body = await ok('/reports/weekly', '?week=2026-W49');
    expect(body.from).toBe('2026-11-30T00:00:00.000Z');
    expect(body.to).toBe('2026-12-06T23:59:59.999Z');
    expect(body.volume.weeks).toHaveLength(1);
    expect(body.volume.weeks[0]?.total).toBe(2);
  });

  it('combines ?week= with team and include_loadtest', async () => {
    const lt = addService('loadtest-x', 'red');
    addIncident(a, '2026-12-01T00:00:00.000Z');
    addIncident(lt, '2026-12-01T00:00:00.000Z');
    addIncident(b, '2026-12-01T00:00:00.000Z');
    expect((await ok('/reports/weekly', '?week=2026-W49&team=red')).volume.weeks[0]?.total).toBe(1);
    expect((await ok('/reports/weekly', '?week=2026-W49&team=red&include_loadtest=true')).volume.weeks[0]?.total).toBe(2);
  });

  it('rejects a bad ?week= or week with from/to, naming week', async () => {
    for (const q of [
      '?week=2026-w49',
      '?week=2026W49',
      '?week=2026-W00',
      '?week=2026-W54',
      '?week=2025-W53',
      '?week=',
      '?week=2026-W49&from=2026-11-30T00:00:00Z',
      '?week=2026-W49&to=2026-12-01T00:00:00Z',
    ]) {
      const res = await get('/reports/weekly', q);
      expect(res.status, q).toBe(400);
      const body = (await res.json()) as { issues: { path: string[] }[] };
      expect(body.issues[0]?.path, q).toContain('week');
    }
  });

  it('matches the standalone endpoints for the same params, with and without team', async () => {
    addIncident(a, '2026-11-25T00:00:00.000Z', 'SEV1', '2026-11-25T01:00:00.000Z');
    addIncident(b, '2026-11-26T00:00:00.000Z', 'SEV3', '2026-11-26T02:00:00.000Z');
    for (const team of ['', '&team=red']) {
      const q = `?from=2026-11-20T00:00:00Z&to=2026-11-30T00:00:00Z${team}`;
      const weekly = await ok('/reports/weekly', q);
      const rt = await ok<{ services: unknown[]; teams: unknown[] }>('/reports/response-times', q);
      const vol = await ok<{ weeks: unknown[] }>('/reports/volume', q);
      expect(weekly.response_times).toEqual({ services: rt.services, teams: rt.teams });
      expect(weekly.volume.weeks).toEqual(vol.weeks);
    }
  });

  it('team filter narrows every section', async () => {
    addIncident(a, '2026-11-25T00:00:00.000Z');
    addIncident(b, '2026-11-26T00:00:00.000Z');
    await addItem(a, '2026-12-10');
    await addItem(b, '2026-12-11');
    const body = await ok('/reports/weekly', '?team=red');
    expect(body.team).toBe('red');
    expect(body.response_times.services).toHaveLength(1);
    const total = (weeks: { total: number }[]) => weeks.reduce((n, w) => n + w.total, 0);
    expect(total(body.volume.weeks)).toBeGreaterThan(0);
    const all = await ok('/reports/weekly');
    expect(total(all.volume.weeks)).toBeGreaterThan(total(body.volume.weeks));
    expect(body.slo.map((s) => s.service_id)).toEqual([a]);
    expect(body.action_items.items.map((i) => i.service_id)).toEqual([a]);
  });

  it('slo is the current window and ignores the range; matches GET /slo', async () => {
    addIncident(a, '2026-11-29T00:00:00.000Z', 'SEV1', '2026-11-29T02:00:00.000Z');
    const plain = await ok('/reports/weekly');
    const far = await ok('/reports/weekly', '?from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z');
    expect(far.slo).toEqual(plain.slo);
    const slo = await ok<
      { service_id: number; slo_target: number; availability_percent: number; error_budget: { remaining_seconds: number } }[]
    >('/slo');
    expect(plain.slo.map((s) => [s.service_id, s.slo_target, s.availability_percent, s.budget_remaining_seconds])).toEqual(
      slo.map((s) => [s.service_id, s.slo_target, s.availability_percent, s.error_budget.remaining_seconds]),
    );
    expect(plain.slo[0]?.availability_percent).toBeLessThan(100);
  });

  it('lists open items regardless of range, ordered by due date then id, with overdue flags', async () => {
    const late = await addItem(a, '2026-12-05');
    const yesterday = await addItem(a, '2026-11-29');
    const today = await addItem(b, '2026-11-30');
    const done = await addItem(b, '2026-11-01', 'done');
    const sameDay = await addItem(b, '2026-11-29');
    const body = await ok('/reports/weekly', '?from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z');
    const items = body.action_items.items;
    expect(items.map((i) => i.id)).toEqual([yesterday, sameDay, today, late]);
    expect(items.map((i) => i.id)).not.toContain(done);
    expect(items.map((i) => i.overdue)).toEqual([true, true, false, false]);
    expect(body.action_items.open_count).toBe(4);
    expect(body.action_items.overdue_count).toBe(2);
    expect(Object.keys(items[0] ?? {}).sort()).toEqual(
      ['due_date', 'id', 'incident_id', 'overdue', 'owner_email', 'service_id', 'service_name', 'title'].sort(),
    );
  });

  it('unknown team gives 200 with empty sections', async () => {
    addIncident(a, '2026-11-25T00:00:00.000Z');
    await addItem(a, '2026-12-10');
    const body = await ok('/reports/weekly', '?team=nope');
    expect(body.response_times.services).toEqual([]);
    expect(body.volume.weeks.length).toBeGreaterThan(0);
    expect(body.volume.weeks.every((w) => w.total === 0)).toBe(true);
    expect(body.slo).toEqual([]);
    expect(body.action_items).toEqual({ open_count: 0, overdue_count: 0, items: [] });
  });
});

describe('parseRange', () => {
  it('defaults from the given now and day count', () => {
    expect(parseRange({}, NOW, 7)).toMatchObject({
      from: '2026-11-23T12:00:00.000Z',
      to: '2026-11-30T12:00:00.000Z',
    });
  });
  it('normalises offsets and rejects from after to', () => {
    expect(parseRange({ from: '2026-11-01T02:00:00+02:00', to: '2026-11-02T00:00:00Z' }, NOW, 30)).toMatchObject({
      from: '2026-11-01T00:00:00.000Z',
    });
    expect(parseRange({ from: '2026-11-03T00:00:00Z', to: '2026-11-02T00:00:00Z' }, NOW, 30)).toEqual({
      issues: [{ code: 'custom', path: ['from'], message: 'from must not be after to' }],
    });
  });
});
