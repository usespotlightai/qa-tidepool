import { describe, expect, it } from 'vitest';
import { formatDuration, isValidTimeZone, formatPercent, formatTime, table } from '../src/format.js';

describe('table', () => {
  const columns = [
    { header: 'ID', key: 'id' },
    { header: 'NAME', key: 'name' },
    { header: 'NOTE', key: 'note' },
  ] as const;

  it('aligns columns and trims trailing space', () => {
    const rows = [
      { id: '1', name: 'billing', note: 'x' },
      { id: '10', name: 'a', note: '' },
    ];
    expect(table(rows, [...columns])).toBe(
      ['ID  NAME     NOTE', '1   billing  x', '10  a', ''].join('\n'),
    );
  });

  it('prints only headers for no rows', () => {
    expect(table([], [...columns])).toBe('ID  NAME  NOTE\n');
  });
});

describe('formatTime', () => {
  it('formats UTC', () => {
    expect(formatTime('2026-01-02T03:04:05.678Z')).toBe('2026-01-02 03:04:05Z');
  });

  it('converts offsets to UTC', () => {
    expect(formatTime('2026-01-02T01:00:00+02:00')).toBe('2026-01-01 23:00:00Z');
  });

  it('returns invalid input unchanged', () => {
    expect(formatTime('garbage')).toBe('garbage');
    expect(formatTime('garbage', 'Europe/Berlin')).toBe('garbage');
  });

  it('shows Berlin as CET in winter and CEST in summer', () => {
    expect(formatTime('2026-01-02T03:04:05Z', 'Europe/Berlin')).toBe('2026-01-02 04:04:05 CET');
    expect(formatTime('2026-07-02T03:04:05Z', 'Europe/Berlin')).toBe('2026-07-02 05:04:05 CEST');
  });

  it('switches abbreviation at the DST boundary', () => {
    expect(formatTime('2026-03-29T00:59:59Z', 'Europe/Berlin')).toBe('2026-03-29 01:59:59 CET');
    expect(formatTime('2026-03-29T01:00:00Z', 'Europe/Berlin')).toBe('2026-03-29 03:00:00 CEST');
  });

  it('uses North American abbreviations', () => {
    expect(formatTime('2026-01-02T03:04:05Z', 'America/New_York')).toBe('2026-01-01 22:04:05 EST');
  });

  // Zones with no abbreviation in English fall back to the GMT offset form.
  it('handles half-hour zones', () => {
    expect(formatTime('2026-01-02T03:04:05Z', 'Asia/Kolkata')).toBe('2026-01-02 08:34:05 GMT+5:30');
  });

  it('rolls the date over across midnight', () => {
    expect(formatTime('2026-12-31T23:30:00Z', 'Europe/Berlin')).toBe('2027-01-01 00:30:00 CET');
  });

  it('prints midnight as 00, not 24', () => {
    expect(formatTime('2026-01-01T23:00:00Z', 'Europe/Berlin')).toBe('2026-01-02 00:00:00 CET');
  });
});

describe('formatDuration and formatPercent', () => {
  it.each([
    [0, '0s'],
    [0.4, '0s'],
    [59.6, '1m 00s'],
    [2592, '43m 12s'],
    [3900, '1h 05m'],
    [93600, '1d 2h'],
    [-1408, '23m 28s'],
  ])('formats %s as %s', (s, want) => expect(formatDuration(s)).toBe(want));

  it('formats percents with three decimals', () => expect(formatPercent(99.9123)).toBe('99.912%'));
});

describe('isValidTimeZone', () => {
  it('accepts IANA zones and rejects others', () => {
    expect(isValidTimeZone('Europe/Berlin')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });
});
