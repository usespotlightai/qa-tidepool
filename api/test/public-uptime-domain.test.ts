import { describe, expect, it } from 'vitest';
import { dailyUptime } from '../src/domain/public-status.js';

const H = 3_600_000;
const D = 24 * H;
const iso = (ms: number) => new Date(ms).toISOString();
const base = Date.UTC(2026, 5, 10);
const run = (o: { incidents?: { severity: 'SEV1' | 'SEV2' | 'SEV3'; created_at: string; resolved_at: string | null }[]; windows?: { id: number; service_id: number; starts_at: string; ends_at: string; canceled_at: string | null }[]; now: number }) =>
  dailyUptime({ incidents: o.incidents ?? [], windows: o.windows ?? [], now: new Date(o.now), days: 90 });
const inc = (s: number, e: number | null, severity: 'SEV1' | 'SEV2' | 'SEV3' = 'SEV1') => ({
  severity,
  created_at: iso(s),
  resolved_at: e === null ? null : iso(e),
});

describe('dailyUptime', () => {
  it('no incidents: 90 entries of 100, oldest first, ending today', () => {
    const r = run({ now: base + 5 * H });
    expect(r).toHaveLength(90);
    expect(r.every((d) => d.uptime_percent === 100)).toBe(true);
    expect(r[89]!.date).toBe('2026-06-10');
    expect(r[0]!.date).toBe('2026-03-13');
  });
  it('incident spanning midnight splits across two days', () => {
    const r = run({ incidents: [inc(base - 6 * H, base + 3 * H)], now: base + 12 * H });
    expect(r[88]!.uptime_percent).toBe(75);
    expect(r[89]!.uptime_percent).toBe(75); // 3h of 12h elapsed
  });
  it('rounds to 3 decimals', () => {
    const r = run({ incidents: [inc(base - D, base - D + 1000)], now: base + H });
    expect(r[88]!.uptime_percent).toBe(99.999);
  });
  it('ignores incidents older than 90 days and SEV3', () => {
    const r = run({ incidents: [inc(base - 100 * D, base - 95 * D), inc(base, base + H, 'SEV3')], now: base + 2 * H });
    expect(r.every((d) => d.uptime_percent === 100)).toBe(true);
  });
  it('unresolved incident runs to now; today counts elapsed only', () => {
    const r = run({ incidents: [inc(base + 6 * H, null)], now: base + 12 * H });
    expect(r[89]!.uptime_percent).toBe(50);
  });
  it('maintenance covering an incident gives 100; full-day maintenance gives 100', () => {
    const w = { id: 1, service_id: 1, starts_at: iso(base - D), ends_at: iso(base), canceled_at: null };
    const r = run({ incidents: [inc(base - 20 * H, base - 2 * H)], windows: [w], now: base + 6 * H });
    expect(r[88]!.uptime_percent).toBe(100);
  });
  it('clock at 23:59:59 and 00:00:00', () => {
    const late = run({ incidents: [inc(base, null)], now: base + D - 1000 });
    expect(late[89]!.uptime_percent).toBe(0);
    const mid = run({ incidents: [inc(base - H, null)], now: base });
    expect(mid[89]).toEqual({ date: '2026-06-10', uptime_percent: 100 });
    expect(mid[88]!.uptime_percent).toBe(95.833);
  });
});
