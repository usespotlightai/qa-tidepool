import { describe, expect, it } from 'vitest';
import { computeServiceMetrics, type MetricsIncident } from '../src/domain/metrics.js';

const inc = (over: Partial<MetricsIncident>): MetricsIncident => ({
  service_id: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  acknowledged_at: null,
  resolved_at: null,
  ...over,
});

describe('computeServiceMetrics', () => {
  it('returns [] for no services', () => {
    expect(computeServiceMetrics([], [inc({})])).toEqual([]);
  });

  it('gives count 0 and nulls for a service without incidents', () => {
    expect(computeServiceMetrics([{ id: 1, name: 'a' }], [])).toEqual([
      { service_id: 1, service_name: 'a', incident_count: 0, mtta_seconds: null, mttr_seconds: null },
    ]);
  });

  it('averages unrounded and counts incidents lacking timestamps', () => {
    const [m] = computeServiceMetrics(
      [{ id: 1, name: 'a' }],
      [
        inc({ acknowledged_at: '2026-01-01T00:00:10.000Z', resolved_at: '2026-01-01T00:01:00.000Z' }),
        inc({ acknowledged_at: '2026-01-01T00:00:21.000Z' }),
        inc({}),
      ],
    );
    expect(m?.incident_count).toBe(3);
    expect(m?.mtta_seconds).toBe(15.5);
    expect(m?.mttr_seconds).toBe(60);
  });

  it('excludes negative and unparseable durations from means but still counts them', () => {
    const [m] = computeServiceMetrics(
      [{ id: 1, name: 'a' }],
      [
        inc({ acknowledged_at: '2025-12-31T23:59:00.000Z', resolved_at: 'garbage' }),
        inc({ acknowledged_at: '2026-01-01T00:00:30.000Z' }),
      ],
    );
    expect(m?.incident_count).toBe(2);
    expect(m?.mtta_seconds).toBe(30);
    expect(m?.mttr_seconds).toBeNull();
  });

  it('ignores incidents of other services', () => {
    const res = computeServiceMetrics(
      [{ id: 1, name: 'a' }, { id: 2, name: 'b' }],
      [inc({ service_id: 2 })],
    );
    expect(res.map((r) => r.incident_count)).toEqual([0, 1]);
  });
});
