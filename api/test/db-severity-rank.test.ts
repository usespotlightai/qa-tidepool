import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { SEVERITY_RANK_SQL } from '../src/domain/types.js';
import { buildOldDb, tmpDbDir } from './support/tmp-db.js';

const dir = tmpDbDir('tidepool-rank-');
const SEVS = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const STATUSES = ['triggered', 'acknowledged', 'resolved'];
const COUNT = 400;
const json = { 'content-type': 'application/json' };

// Pre-migration schema: owner columns present, no severity_rank.
const makeOldDb = (path: string): void => {
  buildOldDb(path, (old) => {
  old.exec(`
    CREATE TABLE services (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3, escalation_timeout_minutes INTEGER NOT NULL DEFAULT 15,
      slo_target REAL NOT NULL DEFAULT 99.9
    );
    CREATE TABLE incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id),
      title TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
      status TEXT NOT NULL DEFAULT 'triggered' CHECK (status IN ('triggered', 'acknowledged', 'resolved')),
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      assignee TEXT,
      owner_name TEXT,
      owner_email TEXT CHECK ((owner_name IS NULL) = (owner_email IS NULL))
    );
    INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
  `);
  const ins = old.prepare(
    'INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (1, ?, ?, ?, ?)',
  );
  for (let i = 0; i < COUNT; i++) {
    const day = String((i % 28) + 1).padStart(2, '0');
    ins.run(`inc ${i}`, SEVS[i % 4], STATUSES[i % 3], `2026-01-${day}T0${i % 10}:00:00.000Z`);
  }
  });
};

const now = () => new Date('2026-02-01T00:00:00.000Z');
const ENDPOINTS = [
  '/incidents',
  '/incidents?severity=SEV2',
  '/incidents/7',
  '/incidents/400',
  '/reports/incidents.csv?from=2026-01-01&to=2026-02-01',
  '/reports/volume',
];
const snapshot = async (path: string): Promise<string[]> => {
  const app = createApp(openDb(path), { now });
  const out: string[] = [];
  for (const url of ENDPOINTS) {
    const res = await app.request(url);
    out.push(`${res.status} ${await res.text()}`);
  }
  return out;
};

describe('incidents.severity_rank migration', () => {
  it('backfills a copy of a populated db, keeps responses, and is a no-op the second time', async () => {
    const src = join(dir, 'old.db');
    makeOldDb(src);
    // Baseline: responses computed from a copy before it is migrated, via an in-memory-equivalent
    // pre-migration reading of the same rows.
    const raw = new Database(src, { readonly: true });
    const expected = raw.prepare('SELECT id, severity FROM incidents ORDER BY id').all() as {
      id: number;
      severity: string;
    }[];
    raw.close();

    const copy = join(dir, 'copy.db');
    copyFileSync(src, copy);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const db = openDb(copy);
    expect(info).toHaveBeenCalledWith(`migration severity_rank added backfilled=${COUNT}`);
    const rows = db.prepare('SELECT id, severity, severity_rank FROM incidents ORDER BY id').all() as {
      id: number;
      severity: string;
      severity_rank: number;
    }[];
    expect(rows).toHaveLength(COUNT);
    for (const r of rows) expect(r.severity_rank).toBe(Number(r.severity.slice(3)));
    expect(rows.map((r) => ({ id: r.id, severity: r.severity }))).toEqual(expected);

    const before = db.prepare('SELECT * FROM incidents ORDER BY id').all();
    const schemaBefore = db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all();
    db.close();
    info.mockClear();
    const again = openDb(copy);
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('severity_rank'));
    expect(again.prepare('SELECT * FROM incidents ORDER BY id').all()).toEqual(before);
    expect(again.prepare('SELECT sql FROM sqlite_master ORDER BY name').all()).toEqual(schemaBefore);
    again.close();
    info.mockRestore();

    // API output: no rank key, text severity unchanged, same as the fresh-schema reading of the same rows.
    const app = createApp(openDb(copy), { now });
    const list = (await (await app.request('/incidents?')).json()) as Record<string, unknown>[];
    expect(list).toHaveLength(COUNT);
    for (const r of list) {
      expect(r).not.toHaveProperty('severity_rank');
      expect(r.severity).toBe(expected.find((e) => e.id === r.id)?.severity);
    }
    const csv = await (await app.request('/reports/incidents.csv?from=2026-01-01&to=2026-02-01')).text();
    expect(csv).not.toContain('severity_rank');
  });

  it('responses are identical whether the rank column was migrated or absent', async () => {
    const src = join(dir, 'old2.db');
    makeOldDb(src);
    // Reading through the new code before any rank exists is impossible (migration runs on open), so
    // compare against the same rows with the rank nulled, as old code would have left them.
    const migrated = join(dir, 'migrated.db');
    copyFileSync(src, migrated);
    const nulled = join(dir, 'nulled.db');
    copyFileSync(src, nulled);
    const n = openDb(nulled);
    n.exec('UPDATE incidents SET severity_rank = NULL');
    n.close();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await snapshot(migrated)).toEqual(await snapshot(nulled));
    vi.restoreAllMocks();
  });

  it('reads an old-code row with NULL rank, and derives the rank from the text', async () => {
    const path = join(dir, 'null.db');
    const db = openDb(path);
    db.exec("INSERT INTO services (name, owner_team) VALUES ('s', 't')");
    db.exec(
      "INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'old', 'SEV2', '2026-01-01T00:00:00.000Z')",
    );
    const app = createApp(db, { now });
    const got = (await (await app.request('/incidents/1')).json()) as Record<string, unknown>;
    expect(got).toMatchObject({ severity: 'SEV2' });
    expect(got).not.toHaveProperty('severity_rank');
    const stored = db.prepare('SELECT severity_rank, severity FROM incidents WHERE id = 1').get();
    expect(stored).toEqual({ severity_rank: null, severity: 'SEV2' });
    expect(db.prepare(`SELECT ${SEVERITY_RANK_SQL} AS r FROM incidents WHERE id = 1`).get()).toEqual({ r: 2 });
    // PATCH repairs the rank.
    await app.request('/incidents/1', { method: 'PATCH', headers: json, body: JSON.stringify({ title: 'x' }) });
    expect(db.prepare('SELECT severity_rank FROM incidents WHERE id = 1').get()).toEqual({ severity_rank: 2 });
  });

  it('POST and PATCH keep rank consistent, including the maintenance cap', async () => {
    const db = openDb(':memory:');
    const app = createApp(db, { now });
    await app.request('/services', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ name: 'checkout', owner_team: 'payments' }),
    });
    const post = async (severity: string, extra = {}) =>
      (await (
        await app.request('/incidents', {
          method: 'POST',
          headers: json,
          body: JSON.stringify({ service_id: 1, title: 't', severity, ...extra }),
        })
      ).json()) as { id: number; severity: string };
    const a = await post('SEV1');
    const b = await post('SEV4');
    const rank = (id: number) =>
      (db.prepare('SELECT severity_rank r FROM incidents WHERE id = ?').get(id) as { r: number }).r;
    expect([rank(a.id), rank(b.id)]).toEqual([1, 4]);
    await app.request(`/incidents/${b.id}`, { method: 'PATCH', headers: json, body: JSON.stringify({ severity: 'SEV2' }) });
    expect(rank(b.id)).toBe(2);

    db.exec(
      "INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, created_at, updated_at) VALUES (1, 'm', '2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', 'x', 'x')",
    );
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const capped = await post('SEV1');
    vi.restoreAllMocks();
    expect(capped.severity).toBe('SEV3');
    expect(rank(capped.id)).toBe(3);
  });
});
