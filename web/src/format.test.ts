import { describe, expect, it } from 'vitest';
import { formatDuration, formatIncidentSummary, formatOptionalDuration, formatRelative, formatTime, formatUtc, resolveTimeZone, browserTimeZone, secondsBetween } from './format';

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [45, '45s'],
    [60, '1m'],
    [720, '12m'],
    [3900, '1h 5m'],
    [90000, '1d 1h'],
    [-720, '12m'],
    [44.6, '45s'],
  ])('%s -> %s', (input, out) => {
    expect(formatDuration(input)).toBe(out);
  });
});

describe('formatUtc', () => {
  it('formats an ISO timestamp in UTC', () => {
    expect(formatUtc('2026-12-01T02:05:30.000Z')).toBe('2026-12-01 02:05 UTC');
  });
});

describe('secondsBetween', () => {
  it('gives the seconds from start to end', () => {
    expect(secondsBetween('2026-01-01T10:00:00.000Z', '2026-01-01T11:05:00.000Z')).toBe(3900);
  });

  it('gives 0 for equal timestamps', () => {
    expect(secondsBetween('2026-01-01T10:00:00.000Z', '2026-01-01T10:00:00.000Z')).toBe(0);
  });

  it('gives null when the end is before the start', () => {
    expect(secondsBetween('2026-01-01T10:00:00.000Z', '2026-01-01T09:59:59.000Z')).toBeNull();
  });

  it('gives null when either timestamp is unparsable', () => {
    expect(secondsBetween('not a date', '2026-01-01T10:00:00.000Z')).toBeNull();
    expect(secondsBetween('2026-01-01T10:00:00.000Z', 'not a date')).toBeNull();
  });
});

describe('formatOptionalDuration', () => {
  it('gives n/a for null and a duration otherwise', () => {
    expect(formatOptionalDuration(null)).toBe('n/a');
    expect(formatOptionalDuration(750)).toBe('12m 30s');
    expect(formatOptionalDuration(0)).toBe('0s');
  });
});

describe('time zones', () => {
  it('formatUtc renders in a zone, across a DST boundary', () => {
    expect(formatUtc('2026-03-28T12:00:00.000Z', 'Europe/Berlin')).toMatch(/^2026-03-28 13:00 (CET|GMT\+1)$/);
    expect(formatUtc('2026-03-29T12:00:00.000Z', 'Europe/Berlin')).toMatch(/^2026-03-29 14:00 (CEST|GMT\+2)$/);
  });

  it('formatTime shows the zone and its abbreviation', () => {
    expect(formatTime('2026-07-01T12:00:00.000Z', 'Europe/Berlin')).toMatch(/2:00:00 PM (CEST|GMT\+2)|14:00:00 (CEST|GMT\+2)/);
  });

  it('keeps the old output without a zone, and ignores an invalid one', () => {
    const iso = '2026-12-01T02:05:30.000Z';
    expect(formatUtc(iso)).toBe('2026-12-01 02:05 UTC');
    expect(formatUtc(iso, 'Nowhere/Land')).toBe('2026-12-01 02:05 UTC');
    expect(formatTime(iso)).toBe(new Date(iso).toLocaleString());
    expect(formatTime(iso, 'Nowhere/Land')).toBe(new Date(iso).toLocaleString());
  });

  it('does not throw on an invalid ISO string', () => {
    expect(formatTime('garbage', 'UTC')).toBe('garbage');
    expect(formatUtc('garbage')).toBe('garbage');
  });

  it('resolveTimeZone falls back to the browser zone', () => {
    expect(resolveTimeZone('Europe/Paris')).toBe('Europe/Paris');
    expect(resolveTimeZone('bogus')).toBe(browserTimeZone());
    expect(resolveTimeZone(null)).toBe(browserTimeZone());
  });
});

describe('formatIncidentSummary', () => {
  const incident = { title: 'DB down', severity: 'SEV1', status: 'triggered', created_at: '2026-01-01T10:00:00.000Z' };

  it('lists every field', () => {
    expect(formatIncidentSummary(incident, 'api', 'https://x.test/incidents/3')).toBe(
      '[SEV1] DB down\nStatus: triggered\nService: api\nStarted: 2026-01-01 10:00 UTC\nLink: https://x.test/incidents/3',
    );
  });

  it('honours the time zone', () => {
    expect(formatIncidentSummary(incident, 'api', 'u', 'Europe/Berlin')).toMatch(/Started: 2026-01-01 11:00 (CET|GMT\+1)\n/);
  });

  it('flattens a multi-line title', () => {
    const text = formatIncidentSummary({ ...incident, title: 'a\r\nb\n\nc' }, 'api', 'u');
    expect(text.split('\n')).toHaveLength(5);
    expect(text.split('\n')[0]).toBe('[SEV1] a b c');
  });
});

describe('formatRelative', () => {
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  it.each([
    ['2026-12-10T11:59:30.000Z', 'just now'],
    ['2026-12-10T11:59:00.000Z', '1 minute ago'],
    ['2026-12-10T11:01:00.000Z', '59 minutes ago'],
    ['2026-12-10T11:00:00.000Z', '1 hour ago'],
    ['2026-12-09T12:00:00.000Z', '1 day ago'],
    ['2026-12-07T12:00:00.000Z', '3 days ago'],
    ['2026-12-10T12:05:00.000Z', 'just now'],
    ['not a date', 'not a date'],
  ])('%s -> %s', (iso, out) => {
    expect(formatRelative(iso, now)).toBe(out);
  });
});
