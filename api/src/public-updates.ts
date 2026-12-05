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

// Newest first by default: created_at DESC, with id DESC (strictly increasing) breaking ties; 'asc' mirrors it.
// An optional limit caps the rows after ordering (newest N by default, oldest N for 'asc').
// An optional offset skips that many rows after ordering and limiting rules apply to the rest.
// An optional sinceIso (canonical toISOString form, as stored) keeps updates created at or after it.
export function listPublicUpdates(
  db: Db,
  incidentId: number,
  order: 'asc' | 'desc' = 'desc',
  limit?: number,
  sinceIso?: string,
  offset?: number,
): PublicUpdateRow[] {
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const args: (number | string)[] = [incidentId];
  let sql = `SELECT ${COLUMNS} FROM incident_updates WHERE incident_id = ?`;
  if (sinceIso !== undefined) {
    sql += ' AND created_at >= ?';
    args.push(sinceIso);
  }
  sql += ` ORDER BY created_at ${dir}, id ${dir}`;
  if (offset !== undefined && offset > 0) {
    // SQLite needs a LIMIT before OFFSET; -1 means no limit.
    sql += ' LIMIT ? OFFSET ?';
    args.push(limit ?? -1, offset);
  } else if (limit !== undefined) {
    sql += ' LIMIT ?';
    args.push(limit);
  }
  return db.prepare(sql).all(...args) as PublicUpdateRow[];
}

export function countPublicUpdates(db: Db, incidentId: number, sinceIso?: string): number {
  const row = (
    sinceIso === undefined
      ? db.prepare('SELECT COUNT(*) AS n FROM incident_updates WHERE incident_id = ?').get(incidentId)
      : db
          .prepare('SELECT COUNT(*) AS n FROM incident_updates WHERE incident_id = ? AND created_at >= ?')
          .get(incidentId, sinceIso)
  ) as { n: number };
  return row.n;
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
