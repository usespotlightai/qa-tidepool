import { severitySchema, type Severity } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export type VolumeIncident = { created_at: string; severity: Severity };

export type VolumeWeek = {
  week_start: string;
  total: number;
  by_severity: Record<Severity, number>;
};

/** Monday 00:00:00.000 UTC at or before `ms`. */
function mondayOf(ms: number): number {
  const d = new Date(ms);
  const daysBack = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysBack);
}

const emptyBySeverity = (): Record<Severity, number> => ({ SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 });

/**
 * Incident counts by severity for every UTC Monday-start week overlapping
 * [fromMs, toMs], zero-filled, oldest first. Only incidents whose created_at
 * lies within [fromMs, toMs] (inclusive) are counted.
 */
export function computeWeeklyVolume(
  incidents: VolumeIncident[],
  fromMs: number,
  toMs: number,
): VolumeWeek[] {
  const firstMonday = mondayOf(fromMs);
  const weeks: VolumeWeek[] = [];
  for (let start = firstMonday; start <= toMs; start += WEEK_MS) {
    weeks.push({
      week_start: new Date(start).toISOString().slice(0, 10),
      total: 0,
      by_severity: emptyBySeverity(),
    });
  }
  for (const incident of incidents) {
    const t = Date.parse(incident.created_at);
    if (Number.isNaN(t) || t < fromMs || t > toMs) continue;
    const week = weeks[Math.floor((t - firstMonday) / WEEK_MS)];
    if (week === undefined || !severitySchema.options.includes(incident.severity)) continue;
    week.total += 1;
    week.by_severity[incident.severity] += 1;
  }
  return weeks;
}
