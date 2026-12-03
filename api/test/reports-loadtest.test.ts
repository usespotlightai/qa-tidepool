import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-11-30T12:00:00.000Z');
let app: Hono;
let db: Db;
let real: number;
let lt: number;

const addService = (name: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'red').lastInsertRowid);
const addIncident = (serviceId: number): number =>
  Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, status, created_at)
         VALUES (?, 't', 'SEV2', 'triggered', '2026-11-28T00:00:00.000Z')`,
      )
      .run(serviceId).lastInsertRowid,
  );

type Json = {
  weeks?: { total: number }[];
  volume?: { weeks: { total: number }[] };
  services?: { service_name: string }[];
  response_times?: { services: { service_name: string }[] };
  slo?: { service_name: string }[];
  action_items?: { items: { service_name: string }[] };
};
const get = async (path: string): Promise<Json> => {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
};
const total = (w: { total: number }[] | undefined): number => (w ?? []).reduce((n, x) => n + x.total, 0);

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  real = addService('alpha');
  lt = addService('loadtest-a');
  addService('LoadTest-x');
  addService('my-loadtest-x');
  addIncident(real);
  addIncident(lt);
  addIncident(lt);
});

describe('loadtest- service exclusion', () => {
  it('volume excludes loadtest- by default and includes with the flag', async () => {
    expect(total((await get('/reports/volume')).weeks)).toBe(1);
    expect(total((await get('/reports/volume?include_loadtest=true')).weeks)).toBe(3);
    expect(total((await get('/reports/volume?include_loadtest=false')).weeks)).toBe(1);
  });

  it('response-times filters by service, case-sensitively', async () => {
    const names = (j: Json): string[] => (j.services ?? []).map((s) => s.service_name);
    expect(names(await get('/reports/response-times'))).toEqual(['alpha', 'LoadTest-x', 'my-loadtest-x']);
    expect(names(await get('/reports/response-times?include_loadtest=true'))).toContain('loadtest-a');
  });

  it('weekly excludes from every section and matches standalone endpoints', async () => {
    const names = (j: Json): string[] => (j.slo ?? []).map((s) => s.service_name);
    expect(names(await get('/reports/weekly'))).toEqual(['alpha', 'LoadTest-x', 'my-loadtest-x']);
    expect(names(await get('/reports/weekly?include_loadtest=true'))).toContain('loadtest-a');
    for (const q of ['', '?include_loadtest=true']) {
      const range = `from=2026-11-23T00:00:00.000Z&to=2026-11-30T12:00:00.000Z`;
      const sep = q === '' ? '?' : `${q}&`;
      const w = await get(`/reports/weekly${sep}${range}`);
      const v = await get(`/reports/volume${sep}${range}`);
      const r = await get(`/reports/response-times${sep}${range}`);
      expect(w.volume?.weeks).toEqual(v.weeks);
      expect(w.response_times?.services).toEqual(r.services);
    }
  });

  it('weekly action items skip loadtest- services by default', async () => {
    const pm = (sid: number): void => {
      const inc = addIncident(sid);
      const p = Number(
        db.prepare("INSERT INTO postmortems (incident_id, created_at, updated_at) VALUES (?, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z')").run(inc).lastInsertRowid,
      );
      db.prepare(
        "INSERT INTO action_items (postmortem_id, title, owner_email, due_date, status, created_at, updated_at) VALUES (?, 'x', 'a@b.c', '2026-12-01', 'open', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z')",
      ).run(p);
    };
    pm(real);
    pm(lt);
    const items = async (q: string): Promise<string[]> =>
      ((await get(`/reports/weekly${q}`)).action_items?.items ?? []).map((i) => i.service_name);
    expect(await items('')).toEqual(['alpha']);
    expect((await items('?include_loadtest=true')).sort()).toEqual(['alpha', 'loadtest-a']);
    // the plain action-items list is not a report and keeps loadtest items
    const res = await app.request('/action-items');
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(2);
  });

  it('rejects non true/false flag values', async () => {
    for (const p of ['volume', 'response-times', 'weekly']) {
      expect((await app.request(`/reports/${p}?include_loadtest=1`)).status).toBe(400);
    }
  });
});
