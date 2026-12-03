import type { Db } from './db.js';

const DAY_MS = 86400000;
const BATCH = 100;

export function retentionCutoff(now: Date, retentionDays: number): string {
  return new Date(now.getTime() - retentionDays * DAY_MS).toISOString();
}

// Archives then deletes resolved incidents older than the retention period. An incident whose postmortem
// has an open action item is kept. Each incident is archived and deleted in one transaction.
export function pruneResolvedIncidents(db: Db, now: Date, retentionDays: number): { pruned: number } {
  const cutoff = retentionCutoff(now, retentionDays);
  const ids = db
    .prepare(
      `SELECT i.id FROM incidents i
       WHERE i.status = 'resolved' AND i.resolved_at < ?
         AND NOT EXISTS (
           SELECT 1 FROM postmortems p JOIN action_items a ON a.postmortem_id = p.id
           WHERE p.incident_id = i.id AND a.status = 'open')
       ORDER BY i.resolved_at, i.id LIMIT ?`,
    )
    .all(cutoff, BATCH) as { id: number }[];

  const archive = db.prepare(
    `INSERT OR IGNORE INTO incident_archive (id, service_id, title, severity, created_at, resolved_at, deleted_at)
     SELECT id, service_id, title, severity, created_at, resolved_at, ? FROM incidents WHERE id = ?`,
  );
  const del = [
    'DELETE FROM incident_timeline WHERE incident_id = ?',
    'DELETE FROM incident_escalations WHERE incident_id = ?',
    'DELETE FROM incident_updates WHERE incident_id = ?',
    'DELETE FROM action_items WHERE postmortem_id IN (SELECT id FROM postmortems WHERE incident_id = ?)',
    'DELETE FROM postmortems WHERE incident_id = ?',
    'DELETE FROM incidents WHERE id = ?',
  ].map((sql) => db.prepare(sql));

  const pruneOne = db.transaction((id: number) => {
    archive.run(now.toISOString(), id);
    for (const stmt of del) stmt.run(id);
  });
  for (const { id } of ids) pruneOne(id);
  return { pruned: ids.length };
}
