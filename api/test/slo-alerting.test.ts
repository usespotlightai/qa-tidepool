import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

let app: Hono;
let db: Db;

type Row = { service_name: string; alert: { id: number } | null };

// An open SEV1 for 30 minutes burns the budget fast enough to open an alert on read.
const burn = (id: number): void => {
  db.prepare("INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, 't', 'SEV1', 'triggered', ?)").run(id, ago(30 * 60_000));
};

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  const ins = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
  ins.run('a-burning', 'alpha'); // 1
  ins.run('b-quiet', 'alpha'); // 2
  ins.run('c-burning', 'beta'); // 3
  ins.run('d-burning', 'alpha'); // 4
  ins.run('e-resolved', 'alpha'); // 5
  ins.run('f-archived', 'alpha'); // 6
  for (const id of [1, 3, 4, 6]) burn(id);
  db.prepare("INSERT INTO budget_alerts (service_id, triggered_at, burn_rate_1h, threshold, resolved_at) VALUES (5, ?, 20, 14.4, ?)").run(ago(3_600_000), ago(1_800_000));
  db.prepare('UPDATE services SET archived_at = ? WHERE id = 6').run(ago(1000));
});

const names = async (res: Response) => ((await res.json()) as Row[]).map((r) => r.service_name);

describe('GET /slo?alerting=true', () => {
  it('returns only services with an open alert, counted', async () => {
    const res = await app.request('/slo?alerting=true');
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Row[];
    expect(rows.map((r) => r.service_name)).toEqual(['a-burning', 'c-burning', 'd-burning']);
    expect(rows.every((r) => r.alert !== null)).toBe(true);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('is unchanged without the parameter', async () => {
    const res = await app.request('/slo');
    expect(res.headers.get('x-total-count')).toBe('5');
  });

  it('paginates within the filter and counts before limit/offset', async () => {
    const res = await app.request('/slo?alerting=true&limit=1&offset=1');
    expect(await names(res)).toEqual(['c-burning']);
    expect(res.headers.get('x-total-count')).toBe('3');
  });

  it('combines with team by AND', async () => {
    const res = await app.request('/slo?alerting=true&team=alpha');
    expect(await names(res)).toEqual(['a-burning', 'd-burning']);
    expect(res.headers.get('x-total-count')).toBe('2');
  });

  it('gives [] and 0 when nothing matches', async () => {
    const res = await app.request('/slo?alerting=true&team=nope');
    expect(await res.json()).toEqual([]);
    expect(res.headers.get('x-total-count')).toBe('0');
  });

  it.each(['alerting=false', 'alerting=', 'alerting=1', 'alerting=TRUE', 'alerting=true&alerting=true'])('rejects %s with 400', async (q) => {
    const res = await app.request(`/slo?${q}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-total-count')).toBeNull();
  });

  it('keeps the filtered X-Total-Count on a 304', async () => {
    const first = await app.request('/slo?alerting=true');
    const res = await app.request('/slo?alerting=true', { headers: { 'if-none-match': first.headers.get('etag') as string } });
    expect(res.status).toBe(304);
    expect(res.headers.get('x-total-count')).toBe('3');
  });
});
