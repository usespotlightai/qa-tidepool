import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { emitMaintenanceStarted } from '../src/maintenance-events.js';

const HOUR = 3_600_000;
const base = Date.UTC(2026, 5, 1, 12);
const at = (h: number): string => new Date(base + h * HOUR).toISOString();
const d = (h: number): Date => new Date(base + h * HOUR);

let db: Db;
let svc: number;
let svc2: number;

const win = (service: number, s: string, e: string, canceledAt: string | null = null): number =>
  Number(
    db
      .prepare(
        `INSERT INTO maintenance_windows (service_id, title, description, starts_at, ends_at, canceled_at, created_at, updated_at)
         VALUES (?, 'Upgrade', 'desc', ?, ?, ?, ?, ?)`,
      )
      .run(service, s, e, canceledAt, at(-10), at(-10)).lastInsertRowid,
  );
const sub = (serviceId: number | null = null, paused = 0): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', '["maintenance.started"]', ?, ?, ?, ?)`,
      )
      .run(serviceId, paused, at(-10), at(-10)).lastInsertRowid,
  );
const count = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const events = (): { type: string; service_id: number; payload: string }[] =>
  db.prepare('SELECT * FROM webhook_events ORDER BY id').all() as never;

beforeEach(() => {
  db = openDb(':memory:');
  const ins = db.prepare("INSERT INTO services (name, owner_team) VALUES (?, 'ops')");
  svc = Number(ins.run('api').lastInsertRowid);
  svc2 = Number(ins.run('web').lastInsertRowid);
});

describe('emitMaintenanceStarted', () => {
  it('fires once at starts_at (half-open), not before, and is idempotent', () => {
    sub();
    const id = win(svc, at(1), at(2));
    expect(emitMaintenanceStarted(db, new Date(base + HOUR - 1))).toEqual({ emitted: 0, marked: 0 });
    expect(count('webhook_events')).toBe(0);
    expect(emitMaintenanceStarted(db, d(1))).toEqual({ emitted: 1, marked: 1 });
    expect(emitMaintenanceStarted(db, d(1.5))).toEqual({ emitted: 0, marked: 0 });
    expect(count('webhook_events')).toBe(1);
    expect(count('webhook_deliveries')).toBe(1);
    const e = events()[0]!;
    expect(e.type).toBe('maintenance.started');
    expect(e.service_id).toBe(svc);
    expect(JSON.parse(e.payload)).toEqual({
      maintenance: { id, service_id: svc, title: 'Upgrade', description: 'desc', starts_at: at(1), ends_at: at(2) },
    });
  });

  it('emits nothing for a window canceled before it started', () => {
    sub();
    win(svc, at(1), at(2), at(0.5));
    expect(emitMaintenanceStarted(db, d(1))).toEqual({ emitted: 0, marked: 1 });
    expect(emitMaintenanceStarted(db, d(1.5))).toEqual({ emitted: 0, marked: 0 });
    expect(count('webhook_events')).toBe(0);
  });

  it('emits nothing for a window canceled while active but unobserved', () => {
    win(svc, at(1), at(3), at(1.5));
    expect(emitMaintenanceStarted(db, d(2))).toEqual({ emitted: 0, marked: 1 });
    expect(count('webhook_events')).toBe(0);
  });

  it('only marks a window whose whole span passed unobserved', () => {
    win(svc, at(1), at(2));
    expect(emitMaintenanceStarted(db, d(2))).toEqual({ emitted: 0, marked: 1 });
    expect(emitMaintenanceStarted(db, d(2.5))).toEqual({ emitted: 0, marked: 0 });
    expect(count('webhook_events')).toBe(0);
  });

  it('emits windows starting in the same tick in id order', () => {
    const a = win(svc, at(1), at(2));
    const b = win(svc2, at(1), at(2));
    expect(emitMaintenanceStarted(db, d(1)).emitted).toBe(2);
    expect(events().map((e) => (JSON.parse(e.payload) as { maintenance: { id: number } }).maintenance.id)).toEqual([a, b]);
  });

  it('respects the subscription service filter and paused state', () => {
    const forA = sub(svc);
    const all = sub();
    sub(svc, 1);
    win(svc, at(1), at(2));
    win(svc2, at(1), at(2));
    emitMaintenanceStarted(db, d(1));
    expect(count('webhook_events')).toBe(2);
    const subs = (db.prepare('SELECT subscription_id AS s FROM webhook_deliveries ORDER BY id').all() as { s: number }[]).map(
      (r) => r.s,
    );
    expect(subs.filter((s) => s === forA)).toHaveLength(1);
    expect(subs.filter((s) => s === all)).toHaveLength(2);
    expect(subs).toHaveLength(3);
  });
});

// Reopens a file DB; under a loaded sandbox this has taken 5-15 s, past vitest's 5 s default.
const SLOW_FS_TIMEOUT = 30_000;

describe('started_event_at migration', () => {
  it('does not fire retroactively for active or past windows, fires future ones, and is idempotent', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');
    const real = Date.now();
    const iso = (ms: number): string => new Date(real + ms).toISOString();
    const old = new Database(path);
    old.exec(`
      CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL);
      INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
      CREATE TABLE maintenance_windows (
        id INTEGER PRIMARY KEY AUTOINCREMENT, service_id INTEGER NOT NULL, title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
        canceled_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    `);
    const ins = old.prepare(
      "INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, created_at, updated_at) VALUES (1, 't', ?, ?, 'x', 'x')",
    );
    ins.run(iso(-HOUR), iso(HOUR)); // active
    ins.run(iso(-3 * HOUR), iso(-2 * HOUR)); // past
    ins.run(iso(2 * HOUR), iso(3 * HOUR)); // future
    old.close();

    const migrated = openDb(path);
    db = migrated;
    sub();
    expect(emitMaintenanceStarted(db, new Date(real + HOUR))).toEqual({ emitted: 0, marked: 0 });
    expect(emitMaintenanceStarted(db, new Date(real + 2 * HOUR))).toEqual({ emitted: 1, marked: 1 });
    expect(count('webhook_events')).toBe(1);
    db.close();

    const again = openDb(path);
    db = again;
    // Re-running the migration must not mark the already-started or future windows again.
    expect(emitMaintenanceStarted(db, new Date(real + 4 * HOUR))).toEqual({ emitted: 0, marked: 0 });
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM maintenance_windows WHERE started_event_at IS NULL').get() as { n: number }).n,
    ).toBe(0);
  }, SLOW_FS_TIMEOUT);

  it('re-running on an already migrated db leaves unstarted windows unmarked', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');
    const first = openDb(path);
    first.prepare("INSERT INTO services (name, owner_team) VALUES ('a', 't')").run();
    first
      .prepare(
        "INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, created_at, updated_at) VALUES (1, 't', '2000-01-01T00:00:00.000Z', '2000-01-02T00:00:00.000Z', 'x', 'x')",
      )
      .run();
    first.close();
    db = openDb(path);
    expect(
      (db.prepare('SELECT started_event_at AS s FROM maintenance_windows').get() as { s: string | null }).s,
    ).toBeNull();
  });
});

describe('editing a scheduled window', () => {
  it('fires at the new start, not the old one', async () => {
    let clock = d(0);
    const app: Hono = createApp(db, { now: () => clock });
    sub();
    const res = await app.request(`/services/${svc}/maintenance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Upgrade', starts_at: at(1), ends_at: at(4) }),
    });
    const { id } = (await res.json()) as { id: number };
    const patch = await app.request(`/maintenance/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ starts_at: at(2) }),
    });
    expect(patch.status).toBe(200);
    clock = d(1);
    expect(emitMaintenanceStarted(db, clock).emitted).toBe(0);
    clock = d(2);
    expect(emitMaintenanceStarted(db, clock).emitted).toBe(1);
    expect(count('webhook_events')).toBe(1);
  });
});
