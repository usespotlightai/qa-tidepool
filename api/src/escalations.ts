import type { Db } from './db.js';

export type EscalationRow = {
  id: number;
  incident_id: number;
  from_name: string;
  to_name: string;
  to_email: string;
  created_at: string;
};

export type EscalationInput = { from_name: string; to_name: string; to_email: string };

const COLUMNS = 'id, incident_id, from_name, to_name, to_email, created_at';

// Time is a parameter so the runner can use its injected clock.
export function addEscalation(
  db: Db,
  incidentId: number,
  input: EscalationInput,
  at: Date,
): EscalationRow {
  const info = db
    .prepare(
      'INSERT INTO incident_escalations (incident_id, from_name, to_name, to_email, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(incidentId, input.from_name, input.to_name, input.to_email, at.toISOString());
  return db
    .prepare(`SELECT ${COLUMNS} FROM incident_escalations WHERE id = ?`)
    .get(Number(info.lastInsertRowid)) as EscalationRow;
}

// id is strictly increasing, so it orders entries even when created_at ties.
const DIRECTIONS = { asc: 'ASC', desc: 'DESC' } as const;

export function listEscalations(
  db: Db,
  incidentId: number,
  order: keyof typeof DIRECTIONS = 'asc',
): EscalationRow[] {
  return db
    .prepare(
      `SELECT ${COLUMNS} FROM incident_escalations WHERE incident_id = ? ORDER BY id ${DIRECTIONS[order]}`,
    )
    .all(incidentId) as EscalationRow[];
}

export function countEscalations(db: Db, incidentId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM incident_escalations WHERE incident_id = ?')
    .get(incidentId) as { n: number };
  return row.n;
}
