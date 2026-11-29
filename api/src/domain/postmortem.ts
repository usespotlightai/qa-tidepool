import { z } from 'zod';
import type { IncidentRow } from '../db.js';
import type { EscalationRow } from '../escalations.js';
import type { TimelineRow } from '../timeline.js';

export const timelineEntrySchema = z.strictObject({
  at: z.iso.datetime(),
  kind: z.enum(['note', 'status_change', 'escalation']),
  text: z.string().trim().min(1),
});

export type TimelineEntry = z.infer<typeof timelineEntrySchema>;

type Ranked = { entry: TimelineEntry; rank: number; id: number };

// Ties on `at` sort: creation, timeline rows, escalations, resolution; then by row id.
export function draftTimeline(
  incident: IncidentRow,
  timelineRows: TimelineRow[],
  escalationRows: EscalationRow[],
): TimelineEntry[] {
  const items: Ranked[] = [];
  // incident_timeline escalation rows duplicate incident_escalations, which is the source of truth.
  for (const r of timelineRows) {
    if (r.kind === 'escalation') continue;
    items.push({ entry: { at: r.created_at, kind: r.kind, text: r.body }, rank: 1, id: r.id });
  }
  for (const r of escalationRows) {
    items.push({
      entry: { at: r.created_at, kind: 'escalation', text: `Escalated from ${r.from_name} to ${r.to_name}` },
      rank: 2,
      id: r.id,
    });
  }
  const changes = timelineRows.filter((r) => r.kind === 'status_change');
  if (!changes.some((r) => r.created_at === incident.created_at)) {
    items.push({
      entry: { at: incident.created_at, kind: 'status_change', text: 'Incident created (triggered)' },
      rank: 0,
      id: 0,
    });
  }
  const resolvedAt = incident.resolved_at;
  if (resolvedAt && !changes.some((r) => r.created_at === resolvedAt || /resolved/i.test(r.body))) {
    items.push({
      entry: { at: resolvedAt, kind: 'status_change', text: 'Incident resolved' },
      rank: 3,
      id: 0,
    });
  }
  items.sort(
    (a, b) => Date.parse(a.entry.at) - Date.parse(b.entry.at) || a.rank - b.rank || a.id - b.id,
  );
  return items.map((i) => i.entry);
}
