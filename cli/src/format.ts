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

/** UTC `YYYY-MM-DD HH:MM:SSZ`; an unparseable input is returned unchanged. */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 19).replace('T', ' ') + 'Z';
}
