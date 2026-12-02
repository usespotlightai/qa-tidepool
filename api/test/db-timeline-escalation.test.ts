import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { addTimelineEntry, listTimeline } from '../src/timeline.js';

const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');

const makeOldDb = (path: string): void => {
  const old = new Database(path);
  old.exec(`
    CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL);
    CREATE TABLE incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id),
      title TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'triggered',
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      assignee TEXT
    );
    CREATE TABLE incident_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id),
      kind TEXT NOT NULL CHECK (kind IN ('note', 'status_change')),
      body TEXT NOT NULL,
      author TEXT,
      created_at TEXT NOT NULL
    );
    INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'x', 'SEV2', '2026-01-01T00:00:00.000Z');
    INSERT INTO incident_timeline (id, incident_id, kind, body, author, created_at)
      VALUES (5, 1, 'note', 'first', 'sam', '2026-01-01T00:01:00.000Z'),
             (9, 1, 'status_change', 'acked', NULL, '2026-01-01T00:02:00.000Z');
  `);
  old.close();
};

describe('incident_timeline escalation kind', () => {
  it('migrates an old-schema DB keeping rows, ids and created_at', () => {
    const path = tmpPath();
    makeOldDb(path);
    const db = openDb(path);
    expect(listTimeline(db, 1)).toEqual([
      { id: 5, incident_id: 1, kind: 'note', body: 'first', author: 'sam', created_at: '2026-01-01T00:01:00.000Z' },
      { id: 9, incident_id: 1, kind: 'status_change', body: 'acked', author: null, created_at: '2026-01-01T00:02:00.000Z' },
    ]);
    const e = addTimelineEntry(db, 1, 'escalation', 'paged bob');
    expect(e.kind).toBe('escalation');
    expect(e.id).toBeGreaterThan(9);
  });

  it('is a no-op the second time', () => {
    const path = tmpPath();
    makeOldDb(path);
    openDb(path).close();
    const db = openDb(path);
    const before = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'incident_timeline'").get();
    db.close();
    const again = openDb(path);
    expect(again.prepare("SELECT sql FROM sqlite_master WHERE name = 'incident_timeline'").get()).toEqual(before);
    expect(listTimeline(again, 1)).toHaveLength(2);
    expect(
      again.prepare("SELECT name FROM sqlite_master WHERE name = 'incident_timeline_new'").get(),
    ).toBeUndefined();
  });

  it('allows escalation on a new install and still rejects bogus kinds', () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('s', 't')").run();
    db.prepare(
      "INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'x', 'SEV2', '2026-01-01T00:00:00.000Z')",
    ).run();
    expect(addTimelineEntry(db, 1, 'escalation', 'b').kind).toBe('escalation');
    expect(() => addTimelineEntry(db, 1, 'bogus' as never, 'b')).toThrow();
  });

  it('adds the notification kind to an escalation-era DB, keeping ids', () => {
    const path = tmpPath();
    makeOldDb(path);
    const raw = new Database(path);
    raw.exec(`
      DROP TABLE incident_timeline;
      CREATE TABLE incident_timeline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        incident_id INTEGER NOT NULL REFERENCES incidents(id),
        kind TEXT NOT NULL CHECK (kind IN ('note', 'status_change', 'escalation')),
        body TEXT NOT NULL, author TEXT, created_at TEXT NOT NULL
      );
      INSERT INTO incident_timeline (id, incident_id, kind, body, created_at) VALUES (7, 1, 'escalation', 'e', '2026-01-01T00:01:00.000Z');
    `);
    raw.close();
    const db = openDb(path);
    expect(listTimeline(db, 1).map((r) => r.id)).toEqual([7]);
    const n = addTimelineEntry(db, 1, 'notification', 'Notified x');
    expect(n.kind).toBe('notification');
    expect(n.id).toBeGreaterThan(7);
    db.close();
    expect(listTimeline(openDb(path), 1)).toHaveLength(2);
  });

  it('allows notification on a pre-escalation DB after migration and on new installs', () => {
    const path = tmpPath();
    makeOldDb(path);
    expect(addTimelineEntry(openDb(path), 1, 'notification', 'n').kind).toBe('notification');
    const db = openDb(':memory:');
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('s', 't')").run();
    db.prepare("INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'x', 'SEV2', '2026-01-01T00:00:00.000Z')").run();
    expect(addTimelineEntry(db, 1, 'notification', 'n').kind).toBe('notification');
  });
});
