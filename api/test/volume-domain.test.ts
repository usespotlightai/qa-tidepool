import { describe, expect, it } from 'vitest';
import { computeWeeklyVolume, type VolumeIncident } from '../src/domain/volume.js';
import type { Severity } from '../src/domain/types.js';

const inc = (created_at: string, severity: Severity = 'SEV2'): VolumeIncident => ({ created_at, severity });
const ms = (s: string): number => Date.parse(s);

describe('computeWeeklyVolume', () => {
  it('splits at Sunday 23:59:59.999 vs Monday 00:00', () => {
    const weeks = computeWeeklyVolume(
      [inc('2026-11-29T23:59:59.999Z'), inc('2026-11-30T00:00:00.000Z', 'SEV1')],
      ms('2026-11-23T00:00:00Z'),
      ms('2026-12-02T00:00:00Z'),
    );
    expect(weeks.map((w) => [w.week_start, w.total])).toEqual([
      ['2026-11-23', 1],
      ['2026-11-30', 1],
    ]);
    expect(weeks[0]?.by_severity.SEV2).toBe(1);
    expect(weeks[1]?.by_severity.SEV1).toBe(1);
  });

  it('spans year end', () => {
    const weeks = computeWeeklyVolume([], ms('2026-12-28T00:00:00Z'), ms('2027-01-05T00:00:00Z'));
    expect(weeks.map((w) => w.week_start)).toEqual(['2026-12-28', '2027-01-04']);
  });

  it('zero-fills empty input with all four severities, oldest first', () => {
    const weeks = computeWeeklyVolume([], ms('2026-11-01T00:00:00Z'), ms('2026-11-20T00:00:00Z'));
    expect(weeks.map((w) => w.week_start)).toEqual(['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16']);
    for (const w of weeks) {
      expect(w.total).toBe(0);
      expect(w.by_severity).toEqual({ SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 });
    }
  });

  it('counts incidents exactly at from and to, and ignores those outside', () => {
    const from = ms('2026-11-25T10:00:00Z');
    const to = ms('2026-11-26T10:00:00Z');
    const weeks = computeWeeklyVolume(
      [
        inc('2026-11-25T10:00:00.000Z'),
        inc('2026-11-26T10:00:00.000Z'),
        inc('2026-11-25T09:59:59.999Z'),
        inc('2026-11-26T10:00:00.001Z'),
      ],
      from,
      to,
    );
    expect(weeks).toHaveLength(1);
    expect(weeks[0]?.total).toBe(2);
  });

  it('gives one week when from equals to', () => {
    const t = ms('2026-11-25T10:00:00Z');
    expect(computeWeeklyVolume([inc('2026-11-25T10:00:00.000Z')], t, t)).toEqual([
      { week_start: '2026-11-23', total: 1, by_severity: { SEV1: 0, SEV2: 1, SEV3: 0, SEV4: 0 } },
    ]);
  });
});
