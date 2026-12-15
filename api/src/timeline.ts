import type { Db } from './db.js';

export const TIMELINE_KINDS = ['note', 'status_change', 'escalation', 'notification'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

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

// The WHERE clause shared by listTimeline and countTimeline, so the count always matches the list.
function timelineFilter(incidentId: number, sinceIso?: string, kind?: TimelineKind): { where: string; params: (number | string)[] } {
  const params: (number | string)[] = [incidentId];
  let where = 'incident_id = ?';
  if (sinceIso !== undefined) {
    where += ' AND created_at >= ?';
    params.push(sinceIso);
  }
  if (kind !== undefined) {
    where += ' AND kind = ?';
    params.push(kind);
  }
  return { where, params };
}

// Entries after `since` and before any limit.
export function countTimeline(db: Db, incidentId: number, sinceIso?: string, kind?: TimelineKind): number {
  const { where, params } = timelineFilter(incidentId, sinceIso, kind);
  const row = db.prepare(`SELECT COUNT(*) AS n FROM incident_timeline WHERE ${where}`).get(...params) as { n: number };
  return row.n;
}

export type TimelineOrder = 'asc' | 'desc';

// Default: id order (strictly increasing, so it orders entries even when created_at ties). With an explicit
// order, created_at decides and id breaks ties in the same direction. The direction comes from the enum only.
// An optional sinceIso (UTC toISOString form, like created_at, so the text comparison is chronological) keeps entries
// created at or after it; it applies before the limit. An optional offset skips that many entries after ordering and since, before the limit. An optional limit keeps the first N entries; callers such as export pass none and get them all.
export function listTimeline(
  db: Db,
  incidentId: number,
  limit?: number,
  order?: TimelineOrder,
  sinceIso?: string,
  offset?: number,
  kind?: TimelineKind,
): TimelineRow[] {
  const orderBy = order === undefined ? 'id ASC' : order === 'desc' ? 'created_at DESC, id DESC' : 'created_at ASC, id ASC';
  const { where, params } = timelineFilter(incidentId, sinceIso, kind);
  const sql = `SELECT ${COLUMNS} FROM incident_timeline WHERE ${where} ORDER BY ${orderBy}`;
  if (offset !== undefined) {
    // SQLite needs a LIMIT before OFFSET; -1 means no limit.
    return db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...params, limit ?? -1, offset) as TimelineRow[];
  }
  if (limit === undefined) return db.prepare(sql).all(...params) as TimelineRow[];
  return db.prepare(`${sql} LIMIT ?`).all(...params, limit) as TimelineRow[];
}
