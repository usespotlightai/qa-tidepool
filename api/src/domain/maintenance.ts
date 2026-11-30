/** Minimal shape the maintenance helpers need; full `maintenance_windows` rows satisfy it. */
export type MaintenanceWindow = {
  id: number;
  service_id: number;
  /** Canonical ISO-8601 UTC. */
  starts_at: string;
  /** Canonical ISO-8601 UTC, strictly after `starts_at`. */
  ends_at: string;
  canceled_at: string | null;
};

export type MaintenanceState = 'scheduled' | 'active' | 'completed' | 'canceled';

const ms = (iso: string): number => Date.parse(iso);

/** Derived state. Windows are half-open `[starts_at, ends_at)`; `canceled_at` wins over everything. */
export function maintenanceState(w: MaintenanceWindow, now: Date): MaintenanceState {
  if (w.canceled_at !== null) return 'canceled';
  const t = now.getTime();
  if (t < ms(w.starts_at)) return 'scheduled';
  if (t < ms(w.ends_at)) return 'active';
  return 'completed';
}

/** Half-open overlap: back-to-back windows do not overlap. Does not look at `canceled_at`. */
export function windowsOverlap(
  a: Pick<MaintenanceWindow, 'starts_at' | 'ends_at'>,
  b: Pick<MaintenanceWindow, 'starts_at' | 'ends_at'>,
): boolean {
  return ms(a.starts_at) < ms(b.ends_at) && ms(b.starts_at) < ms(a.ends_at);
}

/**
 * The active (non-canceled, `start <= now < end`) window, if any. Pass one service's windows:
 * overlap is forbidden per service, so at most one exists.
 */
export function activeWindowAt<T extends MaintenanceWindow>(windows: T[], now: Date): T | undefined {
  return windows.find((w) => maintenanceState(w, now) === 'active');
}

/**
 * Sorted, merged (adjacent intervals coalesced) `[startMs, endMs]` intervals of maintenance that
 * has happened by `now`. Pass one service's windows. Never extends past `now`:
 * - scheduled windows and windows canceled before they started contribute nothing;
 * - an active window contributes `[start, now]` (clipped to now);
 * - a window canceled while active contributes `[start, min(canceled_at, end)]`;
 * - a completed window contributes `[start, end]`.
 */
export function mergedIntervals(windows: MaintenanceWindow[], now: Date): [number, number][] {
  const t = now.getTime();
  const out: [number, number][] = [];
  for (const w of windows) {
    const start = ms(w.starts_at);
    const end = ms(w.ends_at);
    if (start > t) continue;
    let stop: number;
    if (w.canceled_at !== null) {
      stop = Math.min(ms(w.canceled_at), end, t);
      if (stop <= start) continue;
    } else {
      stop = Math.min(end, t);
    }
    if (stop > start) out.push([start, stop]);
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  return merged;
}
