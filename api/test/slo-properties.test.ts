import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeSlo, downtimeIntervals, downtimeMs, overlapMs, type SloIncident } from '../src/domain/slo.js';
import { mergedIntervals, type MaintenanceWindow } from '../src/domain/maintenance.js';

const N = 60;
const sec = (s: number): number => s * 1000;
const iso = (s: number): string => new Date(sec(s)).toISOString();
const NUM_RUNS = 300;

const secArb = fc.integer({ min: 0, max: N });
const incidentArb: fc.Arbitrary<SloIncident> = fc.record({
  severity: fc.constantFrom('SEV1', 'SEV2', 'SEV3', 'SEV4'),
  a: secArb,
  b: secArb,
  open: fc.boolean(),
}).map(({ severity, a, b, open }) => ({
  severity,
  created_at: iso(a),
  resolved_at: open ? null : iso(b),
}));
const incidentsArb = fc.array(incidentArb, { maxLength: 8 });

const windowArb: fc.Arbitrary<MaintenanceWindow> = fc.record({
  a: secArb,
  len: fc.integer({ min: 1, max: 30 }),
  cancel: fc.option(secArb, { nil: null }),
}).map(({ a, len, cancel }, ) => ({
  id: 1,
  service_id: 1,
  starts_at: iso(a),
  ends_at: iso(a + len),
  canceled_at: cancel === null ? null : iso(cancel),
}));
const windowsArb = fc.array(windowArb, { maxLength: 5 });
const nowArb = secArb.map((s) => new Date(sec(s)));
const winArb = fc.tuple(secArb, secArb);

const ivArb: fc.Arbitrary<[number, number]> = fc.tuple(secArb, secArb).map(([a, b]) => [sec(a), sec(b)]);
const rawMaintArb = fc.array(ivArb, { maxLength: 5 }).map((ivs) => {
  const out: [number, number][] = [];
  for (const [s, e] of ivs.filter(([s, e]) => s < e).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
});
// Maintenance input: either derived from windows or a raw merged list.
const maintArb: fc.Arbitrary<[number, number][]> = fc.oneof(
  rawMaintArb,
  fc.tuple(windowsArb, nowArb).map(([w, n]) => mergedIntervals(w, n)),
);

/** Per-second oracle over half-open seconds [t, t+1). */
function oracle(incidents: SloIncident[], now: Date, maint: [number, number][], lo: number, hi: number): number {
  let count = 0;
  for (let t = 0; t < N; t++) {
    const s = sec(t);
    const e = sec(t + 1);
    const down = incidents.some((i) => {
      if (i.severity !== 'SEV1' && i.severity !== 'SEV2') return false;
      const cs = Date.parse(i.created_at);
      const ce = i.resolved_at === null ? now.getTime() : Date.parse(i.resolved_at);
      return cs <= s && e <= ce;
    });
    const inMaint = maint.some(([ms, me]) => ms <= s && e <= me);
    if (down && !inMaint && lo <= s && e <= hi) count++;
  }
  return count * 1000;
}

const run = { numRuns: NUM_RUNS };
const asSev1 = (ivs: [number, number][]): SloIncident[] =>
  ivs.map(([s, e]) => ({ severity: 'SEV1', created_at: new Date(s).toISOString(), resolved_at: new Date(e).toISOString() }));

describe('slo downtime properties', () => {
  it('merge is idempotent', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, (inc, now) => {
        const once = downtimeIntervals(inc, now);
        expect(downtimeIntervals(asSev1(once), now)).toEqual(once);
      }),
      run,
    );
  });

  it('merge is order independent (incidents and maintenance windows)', () => {
    fc.assert(
      fc.property(incidentsArb, windowsArb, nowArb, fc.infiniteStream(fc.nat()), (inc, wins, now, rnd) => {
        const shuffle = <T>(xs: T[]): T[] => {
          const a = [...xs];
          const it = rnd[Symbol.iterator]();
          for (let i = a.length - 1; i > 0; i--) {
            const j = it.next().value % (i + 1);
            [a[i], a[j]] = [a[j]!, a[i]!];
          }
          return a;
        };
        const m = mergedIntervals(wins, now);
        expect(mergedIntervals(shuffle(wins), now)).toEqual(m);
        expect(downtimeIntervals(shuffle(inc), now, m)).toEqual(downtimeIntervals(inc, now, m));
      }),
      run,
    );
  });

  it('output is sorted, disjoint, non-adjacent, non-empty and outside maintenance', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, maintArb, (inc, now, maint) => {
        const out = downtimeIntervals(inc, now, maint);
        out.forEach(([s, e], i) => {
          expect(s).toBeLessThan(e);
          if (i > 0) expect(s).toBeGreaterThan(out[i - 1]![1]);
          for (const [ms, me] of maint) expect(s < me && ms < e).toBe(false);
        });
      }),
      run,
    );
  });

  it('downtimeMs is within [0, window] and zero for an empty or inverted window', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, maintArb, winArb, (inc, now, maint, [a, b]) => {
        const d = downtimeMs(inc, new Date(sec(a)), new Date(sec(b)), now, maint);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(Math.max(0, sec(b) - sec(a)));
      }),
      run,
    );
  });

  it('adding maintenance never increases downtime', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, maintArb, winArb, (inc, now, maint, [a, b]) => {
        const lo = new Date(sec(a));
        const hi = new Date(sec(b));
        expect(downtimeMs(inc, lo, hi, now, maint)).toBeLessThanOrEqual(downtimeMs(inc, lo, hi, now));
      }),
      run,
    );
  });

  it('downtimeMs equals the per-second brute force', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, maintArb, winArb, (inc, now, maint, [a, b]) => {
        expect(downtimeMs(inc, new Date(sec(a)), new Date(sec(b)), now, maint)).toBe(
          oracle(inc, now, maint, sec(a), sec(b)),
        );
      }),
      run,
    );
  });

  it('overlapMs matches the oracle and adjacent windows sum to the whole', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, maintArb, secArb, secArb, secArb, (inc, now, maint, x, y, z) => {
        const [p, q, r] = [x, y, z].sort((u, v) => u - v).map(sec) as [number, number, number];
        const ivs = downtimeIntervals(inc, now, maint);
        expect(overlapMs(ivs, p, r)).toBe(overlapMs(ivs, p, q) + overlapMs(ivs, q, r));
        expect(overlapMs(ivs, p, r)).toBe(oracle(inc, now, maint, p, r));
      }),
      run,
    );
  });

  it('computeSlo stays in range', () => {
    fc.assert(
      fc.property(incidentsArb, nowArb, maintArb, fc.constantFrom(90, 99, 99.9), (inc, now, maint, target) => {
        const r = computeSlo({ target, incidents: inc, now, maintenance: maint });
        expect(r.budget_used_seconds).toBeGreaterThanOrEqual(0);
        expect(r.availability_percent).toBeGreaterThanOrEqual(0);
        expect(r.availability_percent).toBeLessThanOrEqual(100);
        expect(r.burn_rate_1h).toBeGreaterThanOrEqual(0);
        expect(r.burn_rate_6h).toBeGreaterThanOrEqual(0);
      }),
      run,
    );
  });
});
