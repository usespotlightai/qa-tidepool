import { describe, expect, it } from 'vitest';
import {
  computeResponseTimes,
  median,
  percentile,
  subtractOverlap,
} from '../src/domain/response-times.js';

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

describe('percentile', () => {
  it('is null for no samples', () => expect(percentile([], 90)).toBeNull());
  it('returns the only sample', () => expect(percentile([7], 90)).toBe(7));
  it.each([
    [9, 9],
    [10, 9],
    [11, 10],
    [20, 18],
    [30, 27],
  ])('p90 of 1..%i is the %ith smallest', (n, expected) => {
    expect(percentile(range(n), 90)).toBe(expected);
  });
});

describe('median', () => {
  it('is null for no samples', () => expect(median([])).toBeNull());
  it('handles one, odd and even counts, and unsorted input', () => {
    expect(median([5])).toBe(5);
    expect(median([9, 1, 5])).toBe(5);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it('does not mutate its input', () => {
    const v = [3, 1, 2];
    median(v);
    expect(v).toEqual([3, 1, 2]);
  });
});

describe('subtractOverlap', () => {
  it('subtracts an interval fully inside', () => {
    expect(subtractOverlap(0, 100, [[20, 50]])).toBe(70);
  });
  it('subtracts partial overlap at the start and the end', () => {
    expect(subtractOverlap(10, 100, [[0, 30]])).toBe(70);
    expect(subtractOverlap(0, 100, [[90, 200]])).toBe(90);
  });
  it('ignores outside and edge-touching intervals', () => {
    expect(subtractOverlap(10, 20, [[0, 10], [20, 30], [40, 50]])).toBe(10);
  });
  it('sums several intervals', () => {
    expect(subtractOverlap(0, 100, [[10, 20], [30, 40]])).toBe(80);
  });
  it('is zero when fully covered', () => {
    expect(subtractOverlap(10, 20, [[0, 100]])).toBe(0);
  });
});

describe('computeResponseTimes', () => {
  const services = [
    { id: 2, name: 'b', owner_team: 'zeta' },
    { id: 1, name: 'a', owner_team: 'alpha' },
    { id: 3, name: 'c', owner_team: 'zeta' },
    { id: 4, name: 'd', owner_team: 'zeta' },
  ];
  const inc = (service_id: number, ack: number | null, res: number | null) => ({
    service_id,
    created_at: '2026-01-01T00:00:00.000Z',
    acknowledged_at: ack === null ? null : new Date(Date.parse('2026-01-01T00:00:00.000Z') + ack * 1000).toISOString(),
    resolved_at: res === null ? null : new Date(Date.parse('2026-01-01T00:00:00.000Z') + res * 1000).toISOString(),
  });

  it('orders services by id and teams by name, with nulls for empty ones', () => {
    const r = computeResponseTimes({ services, incidents: [], maintenance: new Map() });
    expect(r.services.map((s) => s.service_id)).toEqual([1, 2, 3, 4]);
    expect(r.teams.map((t) => t.team)).toEqual(['alpha', 'zeta']);
    expect(r.services[0]?.mtta).toEqual({ count: 0, median_seconds: null, p90_seconds: null });
  });

  it('pools team samples instead of averaging service percentiles', () => {
    const incidents = [inc(2, 10, null), inc(3, 10, null), inc(3, 10, null), inc(3, 100, null)];
    const r = computeResponseTimes({ services, incidents, maintenance: new Map() });
    expect(r.services[1]?.mtta.median_seconds).toBe(10);
    expect(r.services[2]?.mtta.median_seconds).toBe(10);
    expect(r.teams[1]?.mtta).toEqual({ count: 4, median_seconds: 10, p90_seconds: 100 });
    expect(r.teams[1]?.incident_count).toBe(4);
  });

  it('counts incidents without a timestamp only in incident_count', () => {
    const r = computeResponseTimes({ services, incidents: [inc(1, null, null)], maintenance: new Map() });
    expect(r.services[0]?.incident_count).toBe(1);
    expect(r.services[0]?.mtta.count).toBe(0);
    expect(r.services[0]?.mttr.count).toBe(0);
  });

  it('drops negative and unparseable durations', () => {
    const bad = { ...inc(1, -5, null), resolved_at: 'garbage' };
    const r = computeResponseTimes({ services, incidents: [bad], maintenance: new Map() });
    expect(r.services[0]?.incident_count).toBe(1);
    expect(r.services[0]?.mtta.count).toBe(0);
    expect(r.services[0]?.mttr.count).toBe(0);
  });

  it('subtracts only the incident service maintenance', () => {
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const maintenance = new Map<number, [number, number][]>([[1, [[base + 10_000, base + 40_000]]]]);
    const r = computeResponseTimes({
      services,
      incidents: [inc(1, null, 100), inc(2, null, 100)],
      maintenance,
    });
    expect(r.services[0]?.mttr.median_seconds).toBe(70);
    expect(r.services[1]?.mttr.median_seconds).toBe(100);
  });
});
