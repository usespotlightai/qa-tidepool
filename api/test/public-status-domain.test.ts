import { describe, expect, it } from 'vitest';
import { PROBE_FRESH_MS, deriveServiceStatus, isProbeDown } from '../src/domain/public-status.js';

const w = { title: 'x' };
describe('deriveServiceStatus', () => {
  it.each([
    [w, ['SEV1'], 'maintenance'],
    [w, [], 'maintenance'],
    [null, ['SEV1', 'SEV2'], 'outage'],
    [null, ['SEV1', 'SEV4'], 'outage'],
    [null, ['SEV2'], 'degraded'],
    [null, ['SEV3'], 'degraded'],
    [undefined, ['SEV4', 'SEV3'], 'degraded'],
    [null, ['SEV4'], 'operational'],
    [null, [], 'operational'],
  ])('window %j severities %j -> %s', (activeWindow, openSeverities, expected) => {
    expect(deriveServiceStatus({ activeWindow, openSeverities, probeDown: false })).toBe(expected);
  });
});

describe('deriveServiceStatus with probeDown', () => {
  it.each([
    [null, [], 'degraded'],
    [null, ['SEV4'], 'degraded'],
    [null, ['SEV1'], 'outage'],
    [w, [], 'maintenance'],
  ])('window %j severities %j probeDown -> %s', (activeWindow, openSeverities, expected) => {
    expect(deriveServiceStatus({ activeWindow, openSeverities, probeDown: true })).toBe(expected);
  });
});

describe('isProbeDown', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
  it('is down at exactly 3 minutes, not after', () => {
    expect(isProbeDown({ ok: false, checked_at: ago(PROBE_FRESH_MS) }, now)).toBe(true);
    expect(isProbeDown({ ok: false, checked_at: ago(PROBE_FRESH_MS + 1) }, now)).toBe(false);
  });
  it('is not down when ok', () => {
    expect(isProbeDown({ ok: true, checked_at: ago(0) }, now)).toBe(false);
  });
  it('treats a future checked_at as fresh', () => {
    expect(isProbeDown({ ok: false, checked_at: ago(-60_000) }, now)).toBe(true);
  });
});
