import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';

const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');

describe('service slo_target column', () => {
  it('migrates an old-schema db to 99.9, idempotently, with the range CHECK', () => {
    const path = tmpPath();
    const old = new Database(path);
    old.exec(`
      CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 3, escalation_timeout_minutes INTEGER NOT NULL DEFAULT 15);
      INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    `);
    old.close();

    const db = openDb(path);
    expect(db.prepare('SELECT slo_target FROM services').all()).toEqual([{ slo_target: 99.9 }]);
    expect(() => db.prepare('UPDATE services SET slo_target = 89').run()).toThrow();
    expect(() => db.prepare('UPDATE services SET slo_target = 100').run()).toThrow();
    db.prepare('UPDATE services SET slo_target = 99.999').run();
    db.close();

    const again = openDb(path);
    expect(again.prepare('SELECT slo_target FROM services').all()).toEqual([{ slo_target: 99.999 }]);
    again.close();
  });
});
