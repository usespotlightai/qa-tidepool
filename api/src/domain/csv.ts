export const INCIDENT_CSV_COLUMNS = [
  'id',
  'service_id',
  'service_name',
  'owner_team',
  'title',
  'severity',
  'status',
  'created_at',
  'acknowledged_at',
  'resolved_at',
  'responder',
  'owner_name',
  'owner_email',
  'acknowledged_by',
  'resolved_by',
] as const;

/** Indexes (into `INCIDENT_CSV_COLUMNS`) of free-text columns that get the spreadsheet-injection guard. */
export const INCIDENT_CSV_TEXT_COLUMNS: ReadonlySet<number> = new Set(
  ['service_name', 'owner_team', 'title', 'responder', 'owner_name', 'owner_email', 'acknowledged_by', 'resolved_by'].map((n) =>
    INCIDENT_CSV_COLUMNS.indexOf(n as (typeof INCIDENT_CSV_COLUMNS)[number]),
  ),
);

const GUARDED_FIRST = new Set(['=', '+', '-', '@', '\t', '\r']);

/** RFC 4180 cell. A text cell starting with a formula character is prefixed with `'` before quoting. */
export function escapeCell(value: string | null, opts: { text: boolean }): string {
  if (value === null) return '';
  const guarded = opts.text && value.length > 0 && GUARDED_FIRST.has(value[0] as string) ? `'${value}` : value;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/** Header plus rows, every line (including the last) ended with CRLF. */
export function toCsv(
  header: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
  textColumns: ReadonlySet<number>,
): string {
  const lines = [
    header.map((h) => escapeCell(h, { text: false })).join(','),
    ...rows.map((r) => r.map((v, i) => escapeCell(v, { text: textColumns.has(i) })).join(',')),
  ];
  return lines.map((l) => `${l}\r\n`).join('');
}
