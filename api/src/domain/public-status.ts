import { mergedIntervals, type MaintenanceWindow } from './maintenance.js';
import { downtimeIntervals, overlapMs, type SloIncident } from './slo.js';

export type ServiceStatus = 'maintenance' | 'outage' | 'degraded' | 'operational';

/**
 * Public status of one service. Precedence: an active maintenance window, then an open SEV1
 * (outage), then an open SEV2/SEV3 or a failing probe (degraded). SEV4 never changes the status.
 * A probe alone never yields outage. The caller passes only the severities of unresolved incidents.
 */
export function deriveServiceStatus(input: {
  activeWindow: unknown;
  openSeverities: string[];
  probeDown: boolean;
}): ServiceStatus {
  if (input.activeWindow) return 'maintenance';
  if (input.openSeverities.includes('SEV1')) return 'outage';
  if (input.probeDown || input.openSeverities.some((s) => s === 'SEV2' || s === 'SEV3')) return 'degraded';
  return 'operational';
}

/** A probe result older than this is ignored. */
export const PROBE_FRESH_MS = 3 * 60_000;

/** True when a probe's latest result failed and is fresh (inclusive at exactly 3 min; future counts as fresh). */
export function isProbeDown(latest: { ok: boolean; checked_at: string }, now: Date): boolean {
  return !latest.ok && now.getTime() - Date.parse(latest.checked_at) <= PROBE_FRESH_MS;
}

const DAY_MS = 24 * 3_600_000;

export type DailyUptime = { date: string; uptime_percent: number };

/**
 * Uptime per UTC day for ONE service: `days` entries ending with the day of `now`, oldest first.
 * Downtime is the SLO rule (SEV1/SEV2, maintenance excluded). Today counts only elapsed time; a
 * day with no elapsed time (clock at exactly 00:00:00.000) reports 100.
 */
export function dailyUptime(input: {
  incidents: SloIncident[];
  windows: MaintenanceWindow[];
  now: Date;
  days: number;
}): DailyUptime[] {
  const { incidents, windows, now, days } = input;
  const nowMs = now.getTime();
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const intervals = mergedIntervals(windows, now);
  const net = downtimeIntervals(incidents, now, intervals);
  const out: DailyUptime[] = [];
  for (let i = 0; i < days; i++) {
    const start = todayStart - (days - 1 - i) * DAY_MS;
    const end = Math.min(start + DAY_MS, nowMs);
    const elapsed = end - start;
    const down = elapsed > 0 ? overlapMs(net, start, end) : 0;
    const pct = down === 0 ? 100 : Math.round(100 * (1 - down / elapsed) * 1000) / 1000;
    out.push({ date: new Date(start).toISOString().slice(0, 10), uptime_percent: pct });
  }
  return out;
}
