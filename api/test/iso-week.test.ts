import { describe, expect, it } from 'vitest';
import { isoWeekRange } from '../src/domain/iso-week.js';

const iso = (r: { fromMs: number; toMs: number } | null): string[] | null =>
  r && [new Date(r.fromMs).toISOString(), new Date(r.toMs).toISOString()];

describe('isoWeekRange', () => {
  it('resolves a week to Monday..Sunday UTC', () => {
    expect(iso(isoWeekRange('2026-W49'))).toEqual(['2026-11-30T00:00:00.000Z', '2026-12-06T23:59:59.999Z']);
  });
  it('starts 2026-W01 in the previous year', () => {
    expect(iso(isoWeekRange('2026-W01'))?.[0]).toBe('2025-12-29T00:00:00.000Z');
  });
  it('accepts W53 only in years that have it', () => {
    expect(isoWeekRange('2026-W53')).not.toBeNull();
    expect(isoWeekRange('2025-W53')).toBeNull();
  });
  it('rejects malformed labels', () => {
    for (const s of ['2026-W00', '2026-W54', '2026-w49', '2026W49', '', '2026-W9', ' 2026-W49'])
      expect(isoWeekRange(s)).toBeNull();
  });
});
