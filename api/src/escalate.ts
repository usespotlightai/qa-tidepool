import type { Db } from './db.js';
import { minutes, nextEscalation } from './domain/escalation.js';
import type { IncidentStatus } from './domain/types.js';
import { addEscalation, listEscalations } from './escalations.js';
import { loadServiceRotation } from './service-rotations.js';
import { addTimelineEntry } from './timeline.js';
import { incidentEventData, recordEvent, type IncidentInput } from './webhook-events.js';

type IncidentRow = {
  id: number;
  service_id: number;
  status: IncidentStatus;
  created_at: string;
  assignee: string | null;
};

const COLUMNS = 'id, service_id, status, created_at, assignee';

// Escalates at most one level per incident per call. The rule is re-evaluated inside the
// transaction, so an acknowledge that raced in wins and a repeat call at the same `now` is a no-op.
export function runEscalations(db: Db, now: Date): number {
  const ids = db.prepare("SELECT id FROM incidents WHERE status = 'triggered'").all() as {
    id: number;
  }[];
  let count = 0;
  for (const { id } of ids) {
    try {
      if (db.transaction(() => escalateOne(db, id, now))()) count++;
    } catch (err) {
      console.error(`escalation failed for incident ${id}`, err);
    }
  }
  return count;
}

function escalateOne(db: Db, id: number, now: Date): boolean {
  const incident = db.prepare(`SELECT ${COLUMNS} FROM incidents WHERE id = ?`).get(id) as
    | IncidentRow
    | undefined;
  if (!incident || incident.status !== 'triggered') return false;
  const rotation = loadServiceRotation(db, incident.service_id);
  if (!rotation) return false;
  const service = db
    .prepare('SELECT escalation_timeout_minutes AS m FROM services WHERE id = ?')
    .get(incident.service_id) as { m: number } | undefined;
  if (!service) return false;
  const escalations = listEscalations(db, id);
  const last = escalations[escalations.length - 1];
  const assignee = last ? last.to_name : incident.assignee;
  const target = nextEscalation(
    {
      people: rotation.people,
      assignee,
      escalationsSoFar: escalations.length,
      lastEscalationAt: last ? last.created_at : null,
      createdAt: incident.created_at,
      timeoutMinutes: service.m,
      status: incident.status,
    },
    now,
  );
  if (!target) return false;
  const lower = (assignee ?? '').toLowerCase();
  const from = rotation.people.find((p) => p.name.toLowerCase() === lower)?.name ?? assignee ?? '';
  addEscalation(db, id, { from_name: from, to_name: target.name, to_email: target.email }, now);
  db.prepare('UPDATE incidents SET assignee = ? WHERE id = ?').run(target.name, id);
  addTimelineEntry(
    db,
    id,
    'escalation',
    `Escalated from ${from} to ${target.name} after ${service.m} ${minutes(service.m)} without acknowledgement`,
    undefined,
    now,
  );
  const updated = db
    .prepare(
      'SELECT id, service_id, title, severity, status, assignee, created_at, acknowledged_at, resolved_at FROM incidents WHERE id = ?',
    )
    .get(id) as IncidentInput;
  recordEvent(
    db,
    {
      type: 'incident.escalated',
      service_id: updated.service_id,
      data: incidentEventData(updated, { from_name: from, to_name: target.name }),
    },
    now,
  );
  return true;
}
