import Database from 'better-sqlite3';

export type Db = Database.Database;

export type ServiceRow = {
  id: number;
  name: string;
  owner_team: string;
};

export function openDb(path: string): Db {
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      owner_team TEXT NOT NULL
    )
  `);
  return db;
}
