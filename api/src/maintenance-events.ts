import type { Db } from './db.js';
import { maintenanceEventData, recordEvent } from './webhook-events.js';

type WindowRow = {
  id: number;
  service_id: number;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  canceled_at: string | null;
};

// Emits maintenance.started once per window that has begun. Every started window is marked, but only one
// still running and not canceled emits; canceled or fully elapsed ones are just marked. Idempotent.
export function emitMaintenanceStarted(db: Db, now: Date): { emitted: number; marked: number } {
  const at = now.toISOString();
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, service_id, title, description, starts_at, ends_at, canceled_at FROM maintenance_windows
         WHERE started_event_at IS NULL AND starts_at <= ? ORDER BY id`,
      )
      .all(at) as WindowRow[];
    const mark = db.prepare('UPDATE maintenance_windows SET started_event_at = ? WHERE id = ?');
    let emitted = 0;
    for (const row of rows) {
      mark.run(at, row.id);
      if (row.canceled_at !== null || at >= row.ends_at) continue;
      recordEvent(
        db,
        { type: 'maintenance.started', service_id: row.service_id, data: maintenanceEventData(row) },
        now,
      );
      emitted++;
      console.log(
        JSON.stringify({ event: 'maintenance_started_emitted', maintenance_id: row.id, service_id: row.service_id }),
      );
    }
    return { emitted, marked: rows.length };
  })();
}
