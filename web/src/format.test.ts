import { describe, expect, it } from 'vitest';
import { formatDuration, formatOptionalDuration, formatUtc } from './format';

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
