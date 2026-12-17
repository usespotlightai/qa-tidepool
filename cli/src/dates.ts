import { UsageError } from './errors.js';
import { parseSince } from './commands/timeline.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** `YYYY-MM-DD` is a whole UTC day (start or end by `edge`); otherwise ISO-8601 with an offset. Returns epoch ms. */
export function parseWhen(flag: string, value: string | undefined, edge: 'start' | 'end', usage: string): number {
  if (value === undefined || value === '') throw new UsageError(`missing --${flag}\nusage: ${usage}`);
  return parseGiven(flag, value, edge);
}

/** Like `parseWhen`, but an absent flag gives `undefined`; an empty value is an error. */
export function parseOptionalWhen(flag: string, value: string | undefined, edge: 'start' | 'end'): number | undefined {
  return value === undefined ? undefined : parseGiven(flag, value, edge);
}

function parseGiven(flag: string, value: string, edge: 'start' | 'end'): number {
  if (DAY.test(value)) {
    const t = Date.parse(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`);
    if (!Number.isNaN(t) && new Date(t).toISOString().startsWith(value)) return t;
  } else {
    const t = Date.parse(value);
    if (ISO.test(value) && !Number.isNaN(t)) return t;
  }
  throw new UsageError(
    `--${flag} must be a date (YYYY-MM-DD) or an ISO-8601 date-time with a timezone, e.g. 2026-01-07T02:00:00Z: "${value}"`,
  );
}

/** A time bound: a duration (30m, 2h, 7d, 1w) before `now`, else a date or an ISO-8601 time with an offset. Returns epoch ms. */
export function resolveBound(flag: string, value: string | undefined, edge: 'start' | 'end', now: number): number | undefined {
  if (value === undefined) return undefined;
  if (/^[1-9]\d*[mhdw]$/.test(value)) return now - parseSince(value);
  return parseOptionalWhen(flag, value, edge);
}
