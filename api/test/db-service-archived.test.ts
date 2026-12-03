import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { tmpDbPath } from './support/tmp-db.js';

describe('service archived_at column', () => {
  it('migrates an old-schema db to archived_at NULL, idempotently', () => {
    const path = tmpDbPath();
    const old = new Database(path);
    old.exec(`
      CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL);
      INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    `);
    old.close();

    const db = openDb(path);
    expect(db.prepare('SELECT archived_at FROM services').all()).toEqual([{ archived_at: null }]);
    db.close();

    const again = openDb(path);
    expect(again.prepare('SELECT archived_at FROM services').all()).toEqual([{ archived_at: null }]);
    again.close();
  });
});
