import { describe, expect, it } from 'vitest';
import { formatTime, table } from '../src/format.js';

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
  });
});
