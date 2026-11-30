import { describe, expect, it } from 'vitest';
import { averageUptime, formatPercent, uptimeLevel } from './uptime';

describe('uptime helpers', () => {
  it.each([[100, 'ok'], [99.999, 'warning'], [99, 'warning'], [98.999, 'bad'], [0, 'bad']] as const)('level of %s is %s', (pct, level) => {
    expect(uptimeLevel(pct)).toBe(level);
  });

  it('formats percents without trailing zeros', () => {
    expect(formatPercent(100)).toBe('100');
    expect(formatPercent(99.5)).toBe('99.5');
    expect(formatPercent(99.12345)).toBe('99.123');
  });

  it('averages to 3 decimals and handles empty', () => {
    expect(averageUptime([{ date: 'a', uptime_percent: 100 }, { date: 'b', uptime_percent: 99 }, { date: 'c', uptime_percent: 99 }])).toBe(99.333);
    expect(averageUptime([])).toBeNull();
  });
});
