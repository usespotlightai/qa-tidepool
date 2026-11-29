import { describe, expect, it } from 'vitest';
import { computeSlo, downtimeMs, type SloIncident } from '../src/domain/slo.js';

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
