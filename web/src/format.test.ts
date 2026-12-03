import { describe, expect, it } from 'vitest';
import { formatDuration, formatOptionalDuration, formatTime, formatUtc, resolveTimeZone, browserTimeZone } from './format';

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
