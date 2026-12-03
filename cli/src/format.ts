export interface Column<Row> {
  header: string;
  key: keyof Row;
}

/** Aligned plain-text columns with a header row; cells are strings. */
export function table<Row extends Record<string, string>>(rows: Row[], columns: Column<Row>[]): string {
  const cells = [columns.map((c) => c.header), ...rows.map((r) => columns.map((c) => r[c.key]))];
  const widths = columns.map((_, i) => Math.max(...cells.map((row) => row[i]?.length ?? 0)));
  return cells
    .map((row) =>
      row
        .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
        .join('  ')
        .trimEnd() + '\n',
    )
    .join('');
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** `YYYY-MM-DD HH:MM:SS` plus the zone abbreviation; UTC (the default) prints `Z`. An unparseable input is returned unchanged. */
export function formatTime(iso: string, tz = 'UTC'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (tz === 'UTC') return d.toISOString().slice(0, 19).replace('T', ' ') + 'Z';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(d);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return `${p('year')}-${p('month')}-${p('day')} ${p('hour')}:${p('minute')}:${p('second')} ${zoneAbbreviation(d, tz)}`;
}

/**
 * Short zone name at an instant. en-CA names North American zones (EST) but gives `GMT+1` for
 * European ones; en-GB names European zones (CET). Take the first that is a real abbreviation,
 * else fall back to the `GMT+h` form.
 */
function zoneAbbreviation(d: Date, tz: string): string {
  let fallback = '';
  for (const locale of ['en-CA', 'en-GB']) {
    const name = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(d)
      .find((x) => x.type === 'timeZoneName')?.value ?? '';
    if (name !== '' && !name.startsWith('GMT')) return name;
    fallback ||= name;
  }
  return fallback;
}

/** Short relative age such as `42s`, `7m`, `3h`, `2d`; a future time clamps to `0s`, an unparseable input is returned unchanged. */
export function formatAge(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Two largest units of a duration, such as `43m 12s`, `1h 05m`, `1d 2h`; the sign is dropped and seconds are rounded. */
export function formatDuration(seconds: number): string {
  const s = Math.round(Math.abs(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

/** A percentage with three decimals, such as `99.912%`. */
export function formatPercent(value: number): string {
  return `${value.toFixed(3)}%`;
}
