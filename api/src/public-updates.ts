import type { Db } from './db.js';

export const PUBLIC_UPDATE_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const;
export type PublicUpdateStatus = (typeof PUBLIC_UPDATE_STATUSES)[number];

export type PublicUpdateRow = {
  id: number;
  incident_id: number;
  status: PublicUpdateStatus;
  message: string;
  created_at: string;
};

const COLUMNS = 'id, incident_id, status, message, created_at';

export function addPublicUpdate(
  db: Db,
  incidentId: number,
  status: PublicUpdateStatus,
  message: string,
  at: Date = new Date(),
): PublicUpdateRow {
  const info = db
    .prepare('INSERT INTO incident_updates (incident_id, status, message, created_at) VALUES (?, ?, ?, ?)')
    .run(incidentId, status, message, at.toISOString());
  return db
    .prepare(`SELECT ${COLUMNS} FROM incident_updates WHERE id = ?`)
    .get(Number(info.lastInsertRowid)) as PublicUpdateRow;
}

// Newest first: created_at DESC, with id DESC (strictly increasing) breaking ties.
export function listPublicUpdates(db: Db, incidentId: number): PublicUpdateRow[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM incident_updates WHERE incident_id = ? ORDER BY created_at DESC, id DESC`)
    .all(incidentId) as PublicUpdateRow[];
}

// One query for many incidents (no N+1); oldest first by id (unlike listPublicUpdates), as the public status feed needs.
export function listPublicUpdatesFor(db: Db, incidentIds: number[]): PublicUpdateRow[] {
  if (incidentIds.length === 0) return [];
  const marks = incidentIds.map(() => '?').join(', ');
  return db
    .prepare(`SELECT ${COLUMNS} FROM incident_updates WHERE incident_id IN (${marks}) ORDER BY id ASC`)
    .all(...incidentIds) as PublicUpdateRow[];
}

export function latestPublicStatus(db: Db, incidentId: number): PublicUpdateStatus | null {
  const row = db
    .prepare('SELECT status FROM incident_updates WHERE incident_id = ? ORDER BY id DESC LIMIT 1')
    .get(incidentId) as { status: PublicUpdateStatus } | undefined;
  return row ? row.status : null;
}
