import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { addEscalation, listEscalations } from '../src/escalations.js';

const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');

describe('service escalation_timeout_minutes column', () => {
  it('defaults to 15 on a fresh db and enforces the range CHECK', () => {
    const db = openDb(tmpPath());
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('a', 't')").run();
    expect(db.prepare('SELECT escalation_timeout_minutes AS m FROM services').all()).toEqual([
      { m: 15 },
    ]);
    expect(() => db.prepare('UPDATE services SET escalation_timeout_minutes = 0').run()).toThrow();
    expect(() => db.prepare('UPDATE services SET escalation_timeout_minutes = 1441').run()).toThrow();
    db.prepare('UPDATE services SET escalation_timeout_minutes = 1440').run();
    db.close();
  });

  it('migrates an old-schema db to 15, idempotently', () => {
    const path = tmpPath();
    const old = new Database(path);
    old.exec(`
      CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5));
      INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    `);
    old.close();
    const db = openDb(path);
    expect(db.prepare('SELECT escalation_timeout_minutes AS m FROM services').all()).toEqual([
      { m: 15 },
    ]);
    expect(() => db.prepare('UPDATE services SET escalation_timeout_minutes = 0').run()).toThrow();
    db.close();
    const again = openDb(path);
    expect(again.prepare('SELECT escalation_timeout_minutes AS m FROM services').all()).toEqual([
      { m: 15 },
    ]);
    again.close();
  });
});

describe('incident escalations', () => {
  it('round-trips and lists in id order', () => {
    const db = openDb(tmpPath());
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('a', 't')").run();
    db.prepare(
      "INSERT INTO incidents (service_id, title, severity, created_at) VALUES (1, 'x', 'SEV1', '2026-01-01T00:00:00.000Z')",
    ).run();
    const at = new Date('2026-01-01T00:20:00.000Z');
    const first = addEscalation(db, 1, { from_name: 'A', to_name: 'B', to_email: 'b@x.io' }, at);
    expect(first).toEqual({
      id: 1,
      incident_id: 1,
      from_name: 'A',
      to_name: 'B',
      to_email: 'b@x.io',
      created_at: at.toISOString(),
    });
    addEscalation(db, 1, { from_name: 'B', to_name: 'C', to_email: 'c@x.io' }, at);
    expect(listEscalations(db, 1).map((e) => e.to_name)).toEqual(['B', 'C']);
    expect(listEscalations(db, 2)).toEqual([]);
    expect(() =>
      addEscalation(db, 99, { from_name: 'A', to_name: 'B', to_email: 'b@x.io' }, at),
    ).toThrow();
    db.close();
  });
});
