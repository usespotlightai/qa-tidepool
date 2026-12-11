import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { addPublicUpdate, type PublicUpdateStatus } from '../src/public-updates.js';

type U = { status: string; message: string; created_at: string };
type I = {
  id: number;
  service_id: number;
  service_name: string;
  title: string;
  status: string;
  started_at: string;
  updates: U[];
};

const DAY = 86_400_000;
const NOW = new Date(Date.UTC(2026, 5, 1, 12));
const ago = (days: number): string => new Date(NOW.getTime() - days * DAY).toISOString();
let now: Date;
let app: Hono;
let db: Db;

const mkSvc = (name: string): number =>
  Number(db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)').run(name, 'secret-team').lastInsertRowid);
const mkInc = (
  service: number,
  title: string,
  createdDays: number,
  opts: { resolvedDays?: number } = {},
): number =>
  Number(
    db
      .prepare(
        `INSERT INTO incidents (service_id, title, severity, status, created_at, resolved_at, responder, owner_name, owner_email)
         VALUES (?, ?, 'SEV1', ?, ?, ?, 'alice', 'Owner', 'owner@example.com')`,
      )
      .run(
        service,
        title,
        opts.resolvedDays === undefined ? 'triggered' : 'resolved',
        ago(createdDays),
        opts.resolvedDays === undefined ? null : ago(opts.resolvedDays),
      ).lastInsertRowid,
  );
const pub = (id: number, status: PublicUpdateStatus, message: string, at = NOW) =>
  addPublicUpdate(db, id, status, message, at);
const list = async (q = ''): Promise<I[]> =>
  ((await (await app.request(`/public/incidents${q}`)).json()) as { incidents: I[] }).incidents;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  now = NOW;
  db = openDb(':memory:');
  app = createApp(db, { now: () => now });
});

describe('GET /public/incidents', () => {
  it('is empty for an empty system', async () => {
    const res = await app.request('/public/incidents');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ incidents: [] });
  });

  it('hides incidents without public updates and never leaks the internal timeline', async () => {
    const s = mkSvc('checkout');
    mkInc(s, 'hidden', 1);
    const shown = mkInc(s, 'shown', 2);
    pub(shown, 'investigating', 'public msg');
    db.prepare("INSERT INTO incident_timeline (incident_id, kind, body, author, created_at) VALUES (?, 'note', 'SECRET NOTE', 'bob', ?)").run(shown, NOW.toISOString());
    const res = await app.request('/public/incidents');
    const text = await res.text();
    expect(text).not.toContain('SECRET NOTE');
    const body = JSON.parse(text) as { incidents: I[] };
    expect(body.incidents.map((i) => i.title)).toEqual(['shown']);
    expect(body.incidents[0]!.updates.map((u) => u.message)).toEqual(['public msg']);
  });

  it('applies the 90 day window to resolved_at, inclusive, by the injected clock', async () => {
    const s = mkSvc('a');
    const old = mkInc(s, 'old', 200, { resolvedDays: 91 });
    const edge = mkInc(s, 'edge', 200, { resolvedDays: 90 });
    const recent = mkInc(s, 'recent', 200, { resolvedDays: 89 });
    const reopened = mkInc(s, 'reopened', 200);
    db.prepare('UPDATE incidents SET resolved_at = ? WHERE id = ?').run(ago(150), reopened);
    for (const id of [old, edge, recent, reopened]) pub(id, 'resolved', 'm');
    expect((await list()).map((i) => i.title).sort()).toEqual(['edge', 'recent', 'reopened']);
    now = new Date(NOW.getTime() + DAY);
    expect((await list()).map((i) => i.title).sort()).toEqual(['recent', 'reopened']);
  });

  it('shows an internally resolved incident whose latest public status is not resolved', async () => {
    const s = mkSvc('a');
    const id = mkInc(s, 't', 3, { resolvedDays: 1 });
    pub(id, 'investigating', 'one');
    pub(id, 'monitoring', 'two');
    const [i] = await list();
    expect(i!.status).toBe('monitoring');
  });

  it('orders incidents newest first with id tiebreak and updates oldest first', async () => {
    const s = mkSvc('a');
    const a = mkInc(s, 'a', 5);
    const b = mkInc(s, 'b', 1);
    const c = mkInc(s, 'c', 5);
    pub(a, 'investigating', 'first', NOW);
    pub(a, 'identified', 'second', NOW);
    pub(b, 'investigating', 'x');
    pub(c, 'investigating', 'y');
    const out = await list();
    expect(out.map((i) => i.id)).toEqual([b, c, a]);
    expect(out[2]!.updates.map((u) => u.message)).toEqual(['first', 'second']);
    expect(out[2]!.status).toBe('identified');
  });

  it('filters by service_id and validates it', async () => {
    const s1 = mkSvc('one');
    const s2 = mkSvc('two');
    pub(mkInc(s1, 'i1', 1), 'investigating', 'm');
    pub(mkInc(s2, 'i2', 1), 'investigating', 'm');
    expect((await list(`?service_id=${s2}`)).map((i) => i.title)).toEqual(['i2']);
    expect(await list('?service_id=999')).toEqual([]);
    for (const bad of ['abc', '0', '-1']) {
      expect((await app.request(`/public/incidents?service_id=${bad}`)).status).toBe(400);
    }
  });

  it('exposes exactly the public keys and no internal data', async () => {
    const s = mkSvc('checkout');
    const id = mkInc(s, 't', 1);
    pub(id, 'investigating', 'm');
    db.prepare("INSERT INTO incident_escalations (incident_id, from_name, to_name, to_email, created_at) VALUES (?, 'f', 'ESC_NAME', 'esc@example.com', ?)").run(id, NOW.toISOString());
    db.prepare("INSERT INTO postmortems (incident_id, summary, created_at, updated_at) VALUES (?, 'PM_SUMMARY', ?, ?)").run(id, NOW.toISOString(), NOW.toISOString());
    const text = await (await app.request('/public/incidents')).text();
    for (const leak of ['ESC_NAME', 'esc@example.com', 'PM_SUMMARY', 'alice', 'owner@example.com', 'SEV1', 'secret-team']) {
      expect(text).not.toContain(leak);
    }
    const [i] = (JSON.parse(text) as { incidents: I[] }).incidents;
    expect(Object.keys(i!).sort()).toEqual(
      ['id', 'service_id', 'service_name', 'started_at', 'status', 'title', 'updates'].sort(),
    );
    expect(Object.keys(i!.updates[0]!).sort()).toEqual(['created_at', 'message', 'status']);
    expect(i!.service_name).toBe('checkout');
    expect(i!.started_at).toBe(ago(1));
  });

  it('fetches updates in a single query', async () => {
    const s = mkSvc('a');
    for (let n = 0; n < 3; n++) pub(mkInc(s, `t${n}`, n + 1), 'investigating', 'm');
    const spy = vi.spyOn(db, 'prepare');
    await list();
    const updateQueries = spy.mock.calls.filter(([sql]) => /FROM incident_updates WHERE incident_id IN/.test(sql));
    expect(updateQueries).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('logs duration_ms on the public.incidents line', async () => {
    const s = mkSvc('a');
    pub(mkInc(s, 't', 1), 'investigating', 'm');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await list();
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('public.incidents'))!;
    const parsed = JSON.parse(line);
    expect(parsed).toHaveProperty('duration_ms');
    expect(typeof parsed.duration_ms).toBe('number');
    expect(Number.isInteger(parsed.duration_ms)).toBe(true);
    expect(parsed.duration_ms).toBeGreaterThanOrEqual(0);
    expect(parsed).toMatchObject({ event: 'public.incidents', count: 1, service_id: null });
  });
});

describe('GET /public/incidents Cache-Control', () => {
  beforeEach(() => {
    now = NOW;
    db = openDb(':memory:');
    app = createApp(db, { now: () => now });
  });

  it('sends no-store on a 200', async () => {
    const res = await app.request('/public/incidents');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 400', async () => {
    const res = await app.request('/public/incidents?service_id=0');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on a 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.exec('DROP TABLE incidents');
    const res = await app.request('/public/incidents');
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
