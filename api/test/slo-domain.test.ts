import { describe, expect, it } from 'vitest';
import { computeSlo, downtimeIntervals, downtimeMs, overlapMs, type SloIncident } from '../src/domain/slo.js';

const now = new Date('2026-06-30T00:00:00.000Z');
const MIN = 60_000;
const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
const inc = (severity: SloIncident['severity'], startAgo: number, endAgo: number | null): SloIncident => ({
  severity,
  created_at: ago(startAgo),
  resolved_at: endAgo === null ? null : ago(endAgo),
});
const DAY = 86_400_000;
const windowStart = new Date(now.getTime() - 30 * DAY);

describe('downtimeMs', () => {
  it('is 0 with no incidents', () => {
    expect(downtimeMs([], windowStart, now, now)).toBe(0);
  });
  it('counts a resolved incident', () => {
    expect(downtimeMs([inc('SEV1', 90 * MIN, 30 * MIN)], windowStart, now, now)).toBe(60 * MIN);
  });
  it('counts an open incident up to now', () => {
    expect(downtimeMs([inc('SEV2', 10 * MIN, null)], windowStart, now, now)).toBe(10 * MIN);
  });
  it('counts overlapping and nested incidents once', () => {
    const list = [inc('SEV1', 100 * MIN, 60 * MIN), inc('SEV2', 80 * MIN, 40 * MIN), inc('SEV1', 90 * MIN, 70 * MIN)];
    expect(downtimeMs(list, windowStart, now, now)).toBe(60 * MIN);
  });
  it('sums disjoint incidents', () => {
    const list = [inc('SEV1', 100 * MIN, 90 * MIN), inc('SEV1', 50 * MIN, 40 * MIN)];
    expect(downtimeMs(list, windowStart, now, now)).toBe(20 * MIN);
  });
  it('ignores SEV3 and SEV4', () => {
    expect(downtimeMs([inc('SEV3', 60 * MIN, null), inc('SEV4', 60 * MIN, null)], windowStart, now, now)).toBe(0);
  });
  it('clips an incident that began before the window', () => {
    const list = [inc('SEV1', 31 * DAY, 29 * DAY)];
    expect(downtimeMs(list, windowStart, now, now)).toBe(DAY);
    expect(downtimeMs([inc('SEV1', 32 * DAY, 31 * DAY)], windowStart, now, now)).toBe(0);
  });
});

describe('computeSlo', () => {
  it('reports a full budget with no incidents', () => {
    const r = computeSlo({ target: 99.9, incidents: [], now });
    expect(r.window_days).toBe(30);
    expect(r.availability_percent).toBe(100);
    expect(r.budget_used_seconds).toBe(0);
    expect(r.budget_remaining_seconds).toBeCloseTo(r.budget_total_seconds, 6);
    expect(r.burn_rate_1h).toBe(0);
    expect(r.burn_rate_6h).toBe(0);
  });
  it('uses exactly the budget with 43.2 minutes of downtime at 99.9', () => {
    const r = computeSlo({ target: 99.9, incidents: [inc('SEV1', 3 * DAY + 43.2 * MIN, 3 * DAY)], now });
    expect(r.budget_total_seconds).toBeCloseTo(2592, 6);
    expect(r.budget_used_seconds).toBeCloseTo(2592, 6);
    expect(r.budget_remaining_seconds).toBeCloseTo(0, 6);
    expect(r.availability_percent).toBeCloseTo(99.9, 9);
  });
  it('computes burn rates by hand: 30 min in the last hour at 99.9', () => {
    const r = computeSlo({ target: 99.9, incidents: [inc('SEV1', 40 * MIN, 10 * MIN)], now });
    expect(r.burn_rate_1h).toBeCloseTo(500, 6);
    expect(r.burn_rate_6h).toBeCloseTo(83.3333333, 5);
  });
  it('goes negative when overspent', () => {
    const r = computeSlo({ target: 99.9, incidents: [inc('SEV1', 2 * DAY, 1 * DAY)], now });
    expect(r.budget_remaining_seconds).toBeCloseTo(2592 - 86_400, 6);
    expect(r.budget_remaining_seconds).toBeLessThan(0);
    expect(r.availability_percent).toBeLessThan(99.9);
  });
});

describe('maintenance exclusion', () => {
  const win = (startAgo: number, endAgo: number): [number, number] => [now.getTime() - startAgo, now.getTime() - endAgo];
  const range = (inc: SloIncident[], m: [number, number][]) => downtimeMs(inc, windowStart, now, now, m);

  it('is 0 for an incident fully inside a window', () => {
    expect(range([inc('SEV1', 50 * MIN, 20 * MIN)], [win(60 * MIN, 10 * MIN)])).toBe(0);
  });
  it('subtracts a partial overlap at the start and at the end', () => {
    expect(range([inc('SEV1', 60 * MIN, 20 * MIN)], [win(70 * MIN, 40 * MIN)])).toBe(20 * MIN);
    expect(range([inc('SEV1', 60 * MIN, 20 * MIN)], [win(30 * MIN, 10 * MIN)])).toBe(30 * MIN);
  });
  it('one window spanning two incidents removes both', () => {
    const list = [inc('SEV1', 100 * MIN, 90 * MIN), inc('SEV2', 50 * MIN, 40 * MIN), inc('SEV1', 20 * MIN, 10 * MIN)];
    expect(range(list, [win(110 * MIN, 30 * MIN)])).toBe(10 * MIN);
  });
  it('handles a window in the middle of an incident and several windows', () => {
    expect(range([inc('SEV1', 100 * MIN, 0)], [win(80 * MIN, 70 * MIN), win(50 * MIN, 40 * MIN)])).toBe(80 * MIN);
  });
  it('a future window or no interval excludes nothing (caller supplies no interval)', () => {
    expect(range([inc('SEV1', 60 * MIN, 20 * MIN)], [])).toBe(40 * MIN);
  });
  it('burn rate drops when a window covers the last hour; denominators unchanged', () => {
    const incidents = [inc('SEV1', 40 * MIN, null)];
    const before = computeSlo({ target: 99.9, incidents, now });
    const after = computeSlo({ target: 99.9, incidents, now, maintenance: [win(60 * MIN, 0)] });
    expect(before.burn_rate_1h).toBeGreaterThan(0);
    expect(after.burn_rate_1h).toBe(0);
    expect(after.burn_rate_6h).toBe(0);
    expect(after.budget_used_seconds).toBe(0);
    expect(after.availability_percent).toBe(100);
    const partial = computeSlo({ target: 99.9, incidents, now, maintenance: [win(40 * MIN, 20 * MIN)] });
    expect(partial.burn_rate_1h).toBeCloseTo(before.burn_rate_1h / 2, 6);
    expect(partial.availability_percent).toBeCloseTo(100 * (1 - (20 * MIN) / (30 * DAY)), 9);
  });
});

describe('downtimeIntervals + overlapMs', () => {
  const mkRand = (seed: number) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const H = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  it('agrees with a per-window clip of the raw incidents on random inputs', () => {
    const rand = mkRand(42);
    const now = new Date('2026-06-30T12:00:00.000Z');
    const base = now.getTime() - 10 * 24 * H;
    for (let round = 0; round < 50; round++) {
      const incidents = Array.from({ length: 30 }, () => {
        const start = base + Math.floor(rand() * 10 * 24) * H + Math.floor(rand() * 4) * 900_000;
        return {
          severity: (['SEV1', 'SEV2', 'SEV3'] as const)[Math.floor(rand() * 3)]!,
          created_at: iso(start),
          resolved_at: rand() < 0.1 ? null : iso(start + Math.floor(rand() * 60) * 900_000),
        };
      });
      const maintenance: [number, number][] = [[base + 30 * H, base + 40 * H], [base + 100 * H, base + 101 * H]];
      const net = downtimeIntervals(incidents, now, maintenance);
      for (let d = 0; d < 11; d++) {
        const lo = base + d * 24 * H;
        const hi = Math.min(lo + 24 * H, now.getTime());
        // Brute force: count each minute-quarter in the window.
        let expected = 0;
        for (let t = lo; t < hi; t += 900_000) {
          const down = incidents.some(
            (i) =>
              (i.severity === 'SEV1' || i.severity === 'SEV2') &&
              Date.parse(i.created_at) <= t &&
              t < (i.resolved_at === null ? now.getTime() : Date.parse(i.resolved_at)),
          );
          const inMaint = maintenance.some(([s, e]) => s <= t && t < e);
          if (down && !inMaint) expected += 900_000;
        }
        expect(overlapMs(net, lo, hi)).toBe(expected);
      }
    }
  });

  it('keeps disjoint sorted output and handles an incident fully inside maintenance', () => {
    const now = new Date('2026-06-30T12:00:00.000Z');
    const t = Date.parse('2026-06-29T00:00:00.000Z');
    const inc = [
      { severity: 'SEV1' as const, created_at: iso(t + H), resolved_at: iso(t + 2 * H) },
      { severity: 'SEV2' as const, created_at: iso(t + 5 * H), resolved_at: null },
    ];
    expect(downtimeIntervals(inc, now, [[t, t + 3 * H]])).toEqual([[t + 5 * H, now.getTime()]]);
    expect(downtimeIntervals(inc, now)).toEqual([[t + H, t + 2 * H], [t + 5 * H, now.getTime()]]);
  });
});

describe('overlapMs inverted window', () => {
  it('is 0 when hi < lo, not negative (found by slo-properties: seed 130211921)', () => {
    expect(overlapMs([[0, 3000]], 2000, 1000)).toBe(0);
    expect(downtimeMs([inc('SEV1', 3000, null)], new Date(now.getTime() - 1000), new Date(now.getTime() - 2000), now)).toBe(0);
  });
});
