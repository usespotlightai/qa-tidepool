import type { PublicUptimeDay } from '../../api/types';

export type UptimeLevel = 'ok' | 'warning' | 'bad';

export function uptimeLevel(pct: number): UptimeLevel {
  if (pct >= 100) return 'ok';
  if (pct >= 99) return 'warning';
  return 'bad';
}

/** Up to 3 decimals, no trailing zeros: 99.5, 100, 99.95. */
export function formatPercent(pct: number): string {
  return String(Number(pct.toFixed(3)));
}

/** Mean of the daily percents, or null when there are no days. */
export function averageUptime(days: PublicUptimeDay[]): number | null {
  if (days.length === 0) return null;
  return Number((days.reduce((sum, d) => sum + d.uptime_percent, 0) / days.length).toFixed(3));
}
