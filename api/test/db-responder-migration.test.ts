import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import { buildOldDb, tmpDbPath } from './support/tmp-db.js';

const payload = JSON.stringify({ incident: { id: 1, title: 't', assignee: 'alice' } });

const makeOldDb = (path: string): void => {
  buildOldDb(path, (old) =>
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
    CREATE TABLE webhook_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL,
      service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
      payload TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    INSERT INTO incidents (service_id, title, severity, created_at, assignee)
      VALUES (1, 'db down', 'SEV2', '2026-01-01T00:00:00.000Z', 'alice');
    INSERT INTO webhook_events (type, service_id, payload, created_at)
      VALUES ('incident.created', 1, '${payload}', '2026-01-01T00:00:00.000Z');
  `),
  );
};

describe('incident responder migration', () => {
  it('renames the column keeping data, rewrites queued payloads, and is idempotent', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const path = tmpDbPath();
    makeOldDb(path);
    for (let round = 0; round < 2; round++) {
      const db = openDb(path);
      const cols = (db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).map((c) => c.name);
      expect(cols).toContain('responder');
      expect(cols).not.toContain('assignee');
      expect(db.prepare('SELECT responder FROM incidents').get()).toEqual({ responder: 'alice' });
      const p = JSON.parse((db.prepare('SELECT payload FROM webhook_events').get() as { payload: string }).payload);
      expect(p.incident.responder).toBe('alice');
      expect('assignee' in p.incident).toBe(false);
      db.close();
    }
    const renamed = info.mock.calls.filter((c) => c[0] === 'migration incident_responder renamed');
    expect(renamed).toHaveLength(1);
    info.mockRestore();
  });
});
