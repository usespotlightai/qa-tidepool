const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_RE = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;

/** UTC range of an ISO week label like `2026-W49`: Monday 00:00:00.000 to Sunday 23:59:59.999. Null if malformed or nonexistent. */
export function isoWeekRange(label: string): { fromMs: number; toMs: number } | null {
  const m = WEEK_RE.exec(label);
  if (m === null) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  // Week 1 is the week containing Jan 4; find its Monday.
  const jan4 = Date.UTC(year, 0, 4);
  const jan4Dow = (new Date(jan4).getUTCDay() + 6) % 7; // Monday = 0
  const fromMs = jan4 - jan4Dow * DAY_MS + (week - 1) * 7 * DAY_MS;
  // The Thursday of an ISO week decides its year; W53 only exists when it is still in `year`.
  if (new Date(fromMs + 3 * DAY_MS).getUTCFullYear() !== year) return null;
  return { fromMs, toMs: fromMs + 7 * DAY_MS - 1 };
}
