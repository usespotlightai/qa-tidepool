import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';

const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');

describe('service priority column', () => {
  it('migrates an old-schema db to priority 3, idempotently, with the range CHECK', () => {
    const path = tmpPath();
    const old = new Database(path);
    old.exec(`
      CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL);
      INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    `);
    old.close();

    const db = openDb(path);
    expect(db.prepare('SELECT * FROM services').all()).toEqual([
      { id: 1, name: 'checkout', owner_team: 'payments', priority: 3, escalation_timeout_minutes: 15, slo_target: 99.9 },
    ]);
    expect(() => db.prepare('UPDATE services SET priority = 6').run()).toThrow();
    expect(() => db.prepare('UPDATE services SET priority = 0').run()).toThrow();
    db.close();

    const again = openDb(path);
    expect(again.prepare('SELECT priority FROM services').all()).toEqual([{ priority: 3 }]);
    again.close();
  });
});
