import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

// These tests reopen a file DB, so they hit disk; under a loaded sandbox they have taken 5-15 s.
const SLOW_FS_TIMEOUT = 30_000;
const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');

const makeOldDb = (path: string): void => {
  const old = new Database(path);
  old.exec(`
    CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL);
    CREATE TABLE incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id),
      title TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
      status TEXT NOT NULL DEFAULT 'triggered' CHECK (status IN ('triggered', 'acknowledged', 'resolved')),
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      assignee TEXT
    );
    INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    INSERT INTO incidents (service_id, title, severity, status, created_at, assignee)
      VALUES (1, 'db down', 'SEV2', 'triggered', '2026-01-01T00:00:00.000Z', 'alice');
  `);
  old.close();
};

const ownerColumns = (db: Db): string[] =>
  (db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[])
    .map((c) => c.name)
    .filter((n) => n.startsWith('owner_'));

const checkConstraint = (db: Db): void => {
  expect(() => db.prepare("UPDATE incidents SET owner_name = 'Ann' WHERE id = 1").run()).toThrow();
  expect(() =>
    db.prepare("UPDATE incidents SET owner_email = 'a@x.io' WHERE id = 1").run(),
  ).toThrow();
  db.prepare("UPDATE incidents SET owner_name = 'Ann', owner_email = 'a@x.io' WHERE id = 1").run();
  db.prepare('UPDATE incidents SET owner_name = NULL, owner_email = NULL WHERE id = 1').run();
};

describe('incident owner columns', () => {
  it('new incidents have null owners in create, list and get', async () => {
    const app = createApp(openDb(':memory:'));
    const json = { 'content-type': 'application/json' };
    await app.request('/services', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ name: 'checkout', owner_team: 'payments' }),
    });
    const res = await app.request('/incidents', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ service_id: 1, title: 'x', severity: 'SEV3' }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as Record<string, unknown>;
    expect(created).toMatchObject({ owner_name: null, owner_email: null });
    const one = (await (await app.request('/incidents/1')).json()) as Record<string, unknown>;
    expect(one).toMatchObject({ owner_name: null, owner_email: null });
    const all = (await (await app.request('/incidents')).json()) as Record<string, unknown>[];
    expect(all[0]).toMatchObject({ owner_name: null, owner_email: null });
  });

  it('fresh db enforces both-or-neither', () => {
    const db = openDb(':memory:');
    db.exec("INSERT INTO services (name, owner_team) VALUES ('s', 't')");
    db.exec(
      "INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'x', 'SEV1', 'now')",
    );
    checkConstraint(db);
  });

  it('rolls back the whole schema setup when it fails part-way', () => {
    const path = tmpPath();
    const pre = new Database(path);
    // A view squatting on a later table's name makes CREATE TABLE IF NOT EXISTS fail after earlier DDL ran.
    pre.exec('CREATE VIEW incident_escalations AS SELECT 1 AS x');
    pre.close();
    expect(() => openDb(path)).toThrow();
    const check = new Database(path);
    const tables = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    check.close();
    expect(tables).toEqual([]);
  });

  it('migrates an old-schema db without losing data, and is idempotent', async () => {
    const path = tmpPath();
    makeOldDb(path);
    const db = openDb(path);
    expect(ownerColumns(db)).toEqual(['owner_name', 'owner_email']);
    expect(db.prepare('SELECT * FROM incidents').all()).toEqual([
      {
        id: 1,
        service_id: 1,
        title: 'db down',
        severity: 'SEV2',
        status: 'triggered',
        created_at: '2026-01-01T00:00:00.000Z',
        acknowledged_at: null,
        resolved_at: null,
        assignee: 'alice',
        owner_name: null,
        owner_email: null,
        severity_rank: 2,
      },
    ]);
    const res = await createApp(db).request('/incidents/1');
    expect(await res.json()).toMatchObject({ assignee: 'alice', owner_name: null, owner_email: null });
    checkConstraint(db);
    db.close();

    const again = openDb(path);
    expect(ownerColumns(again)).toEqual(['owner_name', 'owner_email']);
    expect(again.prepare('SELECT COUNT(*) AS n FROM incidents').get()).toEqual({ n: 1 });
    again.close();
  }, SLOW_FS_TIMEOUT);
  it('creates the lower(owner_email) index on fresh and migrated DBs, once', () => {
    const indexes = (db: Db): string[] =>
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'incidents' AND name LIKE 'idx_%'").all() as { name: string }[]).map((r) => r.name);
    const fresh = openDb(':memory:');
    expect(indexes(fresh)).toEqual(['idx_incidents_owner_email']);
    const path = tmpPath();
    makeOldDb(path);
    openDb(path).close();
    const migrated = openDb(path);
    expect(indexes(migrated)).toEqual(['idx_incidents_owner_email']);
    const plan = migrated
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM incidents WHERE lower(owner_email) = 'a@x.io'")
      .all() as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toContain('idx_incidents_owner_email');
    migrated.close();
  });
});
