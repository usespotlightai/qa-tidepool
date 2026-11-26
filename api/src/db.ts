import Database from 'better-sqlite3';
import type { IncidentStatus, Severity } from './domain/types.js';

export type Db = Database.Database;

export type ServiceRow = {
  id: number;
  name: string;
  owner_team: string;
};

export type ServiceWithOpenIncidents = ServiceRow & { open_incidents: number };

export type IncidentRow = {
  id: number;
  service_id: number;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  assignee: string | null;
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
  db.exec(`
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id),
      title TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
      status TEXT NOT NULL DEFAULT 'triggered'
        CHECK (status IN ('triggered', 'acknowledged', 'resolved')),
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      assignee TEXT
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id),
      kind TEXT NOT NULL CHECK (kind IN ('note', 'status_change')),
      body TEXT NOT NULL,
      author TEXT,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS oncall_rotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team TEXT NOT NULL,
      person TEXT NOT NULL,
      position INTEGER NOT NULL,
      rotation_start TEXT NOT NULL,
      UNIQUE (team, position)
    )
  `);
  return db;
}
