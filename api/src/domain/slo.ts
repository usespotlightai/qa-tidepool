import type { Severity } from './types.js';

export type SloIncident = { severity: Severity; created_at: string; resolved_at: string | null };

export type SloReport = {
  window_days: number;
  target: number;
  availability_percent: number;
  budget_total_seconds: number;
  budget_used_seconds: number;
  budget_remaining_seconds: number;
  burn_rate_1h: number;
  burn_rate_6h: number;
};

export const WINDOW_DAYS = 30;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// Sorted, disjoint [startMs, endMs] intervals of SEV1/SEV2 downtime, net of maintenance. An
// unresolved incident runs to `now`. Overlapping incidents are merged so overlap counts once.
// `maintenance` is a sorted, merged list of intervals (see mergedIntervals); time inside it is not
// downtime. Not clipped to any window.
export function downtimeIntervals(
  incidents: SloIncident[],
  now: Date,
  maintenance: [number, number][] = [],
): [number, number][] {
  const intervals: [number, number][] = [];
  for (const i of incidents) {
    if (i.severity !== 'SEV1' && i.severity !== 'SEV2') continue;
    const start = Date.parse(i.created_at);
    const end = i.resolved_at === null ? now.getTime() : Date.parse(i.resolved_at);
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) continue;
    intervals.push([start, end]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of intervals) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  const net: [number, number][] = [];
  let m = 0;
  for (const [s, e] of merged) {
    let cursor = s;
    while (m < maintenance.length && maintenance[m]![1] <= cursor) m++;
    let k = m;
    while (k < maintenance.length && maintenance[k]![0] < e) {
      const [ms, me] = maintenance[k]!;
      if (ms > cursor) net.push([cursor, ms]);
      cursor = Math.max(cursor, me);
      if (me >= e) break;
      k++;
    }
    if (cursor < e) net.push([cursor, e]);
    m = k;
  }
  return net;
}

/** Total ms of `intervals` (sorted, disjoint) inside [lo, hi]. */
export function overlapMs(intervals: [number, number][], lo: number, hi: number): number {
  if (hi <= lo) return 0;
  // First interval whose end is after lo.
  let a = 0;
  let b = intervals.length;
  while (a < b) {
    const mid = (a + b) >> 1;
    if (intervals[mid]![1] <= lo) a = mid + 1;
    else b = mid;
  }
  let total = 0;
  for (let i = a; i < intervals.length && intervals[i]![0] < hi; i++) {
    total += Math.min(intervals[i]![1], hi) - Math.max(intervals[i]![0], lo);
  }
  return total;
}

// Total ms of SEV1/SEV2 downtime inside [windowStart, windowEnd]. See downtimeIntervals.
export function downtimeMs(
  incidents: SloIncident[],
  windowStart: Date,
  windowEnd: Date,
  now: Date,
  maintenance: [number, number][] = [],
): number {
  return overlapMs(downtimeIntervals(incidents, now, maintenance), windowStart.getTime(), windowEnd.getTime());
}

export function computeSlo(args: {
  target: number;
  incidents: SloIncident[];
  now: Date;
  maintenance?: [number, number][];
}): SloReport {
  const { target, incidents, now, maintenance = [] } = args;
  const windowMs = WINDOW_DAYS * DAY_MS;
  const allowed = 1 - target / 100;
  const end = now.getTime();
  const down = downtimeMs(incidents, new Date(end - windowMs), now, now, maintenance);
  const burn = (lookbackMs: number): number =>
    downtimeMs(incidents, new Date(end - lookbackMs), now, now, maintenance) / lookbackMs / allowed;
  const total = (windowMs / 1000) * allowed;
  return {
    window_days: WINDOW_DAYS,
    target,
    availability_percent: 100 * (1 - down / windowMs),
    budget_total_seconds: total,
    budget_used_seconds: down / 1000,
    budget_remaining_seconds: total - down / 1000,
    burn_rate_1h: burn(HOUR_MS),
    burn_rate_6h: burn(6 * HOUR_MS),
  };
}
