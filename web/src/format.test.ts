import { describe, expect, it } from 'vitest';
import { formatDuration, formatUtc } from './format';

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
