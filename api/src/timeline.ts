import type { Db } from './db.js';

export type TimelineKind = 'note' | 'status_change' | 'escalation' | 'notification';

export type TimelineRow = {
  id: number;
  incident_id: number;
  kind: TimelineKind;
  body: string;
  author: string | null;
  created_at: string;
};

const COLUMNS = 'id, incident_id, kind, body, author, created_at';

// Takes the Db handle so callers (e.g. status transitions) can use it inside their own transaction.
export function addTimelineEntry(
  db: Db,
  incidentId: number,
  kind: TimelineKind,
  body: string,
  author?: string,
  at: Date = new Date(),
): TimelineRow {
  const info = db
    .prepare(
      'INSERT INTO incident_timeline (incident_id, kind, body, author, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(incidentId, kind, body, author ?? null, at.toISOString());
  return db
    .prepare(`SELECT ${COLUMNS} FROM incident_timeline WHERE id = ?`)
    .get(Number(info.lastInsertRowid)) as TimelineRow;
}

// id is strictly increasing, so it orders entries even when created_at ties.
export function listTimeline(db: Db, incidentId: number): TimelineRow[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM incident_timeline WHERE incident_id = ? ORDER BY id ASC`)
    .all(incidentId) as TimelineRow[];
}
