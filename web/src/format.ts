import type { Service } from './api/types';

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function teamOptions(services: Service[], selected: string): string[] {
  const teams = new Set(services.map((s) => s.owner_team));
  if (selected !== '') teams.add(selected);
  return [...teams].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b));
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// The stored zone if it is a zone this browser knows, else the browser's own.
export function resolveTimeZone(stored: string | null): string {
  return stored !== null && isValidTimeZone(stored) ? stored : browserTimeZone();
}

// Without a zone, the browser's locale rendering. With one, that zone, with its abbreviation shown.
export function formatTime(iso: string, tz?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (tz === undefined || !isValidTimeZone(tz)) return date.toLocaleString();
  return date.toLocaleString(undefined, { timeZone: tz, timeZoneName: 'short' });
}

// "3 days ago" for an ISO timestamp, relative to `nowMs`. A future time reads "just now"; unparsable input is returned as is.
export function formatRelative(iso: string, nowMs: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const seconds = Math.floor((nowMs - then) / 1000);
  const units: [string, number][] = [['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [label, size] of units) {
    const n = Math.floor(seconds / size);
    if (n >= 1) return `${n} ${label}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

// Compact absolute duration with at most the two largest units, e.g. "1h 5m". The caller adds any sign.
export function formatDuration(seconds: number): string {
  let rest = Math.round(Math.abs(seconds));
  const units: [string, number][] = [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]];
  const parts: string[] = [];
  for (const [label, size] of units) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n > 0 && parts.length < 2) parts.push(`${n}${label}`);
  }
  return parts.length > 0 ? parts.join(' ') : '0s';
}

// Seconds from `startIso` to `endIso`, or null if either is unparsable or the end is before the start.
export function secondsBetween(startIso: string, endIso: string): number | null {
  const diff = (Date.parse(endIso) - Date.parse(startIso)) / 1000;
  return Number.isNaN(diff) || diff < 0 ? null : diff;
}

export function formatOptionalDuration(seconds: number | null): string {
  return seconds === null ? 'n/a' : formatDuration(seconds);
}

// "YYYY-MM-DD HH:mm UTC" for an ISO timestamp, or the same in zone `tz` with its abbreviation.
export function formatUtc(iso: string, tz?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (tz === undefined || !isValidTimeZone(tz)) return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} ${get('timeZoneName')}`;
}

// Plain-text incident summary for pasting into other tools. Line breaks in the title are flattened so the summary keeps its five lines.
export function formatIncidentSummary(
  incident: { title: string; severity: string; status: string; created_at: string },
  serviceName: string,
  url: string,
  tz?: string,
): string {
  const title = incident.title.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return [
    `[${incident.severity}] ${title}`,
    `Status: ${incident.status}`,
    `Service: ${serviceName}`,
    `Started: ${formatUtc(incident.created_at, tz)}`,
    `Link: ${url}`,
  ].join('\n');
}
