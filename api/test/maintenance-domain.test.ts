import { describe, expect, it } from 'vitest';
import {
  activeWindowAt,
  maintenanceState,
  mergedIntervals,
  windowsOverlap,
  type MaintenanceWindow,
} from '../src/domain/maintenance.js';

const T = (h: number): string => new Date(Date.UTC(2026, 5, 1, h)).toISOString();
const D = (h: number): Date => new Date(T(h));
const w = (id: number, s: number, e: number, canceled: number | null = null): MaintenanceWindow => ({
  id,
  service_id: 1,
  starts_at: T(s),
  ends_at: T(e),
  canceled_at: canceled === null ? null : T(canceled),
});
const H = 3_600_000;

describe('maintenanceState', () => {
  it('is half-open', () => {
    const x = w(1, 10, 12);
    expect(maintenanceState(x, new Date(D(10).getTime() - 1))).toBe('scheduled');
    expect(maintenanceState(x, D(10))).toBe('active');
    expect(maintenanceState(x, new Date(D(12).getTime() - 1))).toBe('active');
    expect(maintenanceState(x, D(12))).toBe('completed');
  });
  it('canceled wins', () => {
    const x = w(1, 10, 12, 11);
    expect(maintenanceState(x, D(9))).toBe('canceled');
    expect(maintenanceState(x, D(13))).toBe('canceled');
  });
});

describe('windowsOverlap', () => {
  it('back-to-back does not overlap', () => {
    expect(windowsOverlap(w(1, 10, 12), w(2, 12, 14))).toBe(false);
    expect(windowsOverlap(w(2, 12, 14), w(1, 10, 12))).toBe(false);
  });
  it('detects partial and contained overlap', () => {
    expect(windowsOverlap(w(1, 10, 12), w(2, 11, 14))).toBe(true);
    expect(windowsOverlap(w(1, 10, 20), w(2, 12, 14))).toBe(true);
  });
});

describe('activeWindowAt', () => {
  const ws = [w(1, 10, 12), w(2, 12, 14), w(3, 16, 18, 15)];
  it('uses half-open boundaries', () => {
    expect(activeWindowAt(ws, D(9))).toBeUndefined();
    expect(activeWindowAt(ws, D(10))?.id).toBe(1);
    expect(activeWindowAt(ws, D(12))?.id).toBe(2);
    expect(activeWindowAt(ws, D(14))).toBeUndefined();
  });
  it('ignores canceled windows', () => {
    expect(activeWindowAt(ws, D(17))).toBeUndefined();
  });
});

describe('mergedIntervals', () => {
  it('merges adjacent and overlapping intervals', () => {
    expect(mergedIntervals([w(2, 12, 14), w(1, 10, 12)], D(20))).toEqual([[D(10).getTime(), D(14).getTime()]]);
  });
  it('clips an active window to now and depends on now', () => {
    const x = [w(1, 10, 14)];
    expect(mergedIntervals(x, D(9))).toEqual([]);
    expect(mergedIntervals(x, D(11))).toEqual([[D(10).getTime(), D(10).getTime() + H]]);
    expect(mergedIntervals(x, D(15))).toEqual([[D(10).getTime(), D(14).getTime()]]);
  });
  it('counts a window canceled while active only up to canceled_at', () => {
    expect(mergedIntervals([w(1, 10, 14, 11)], D(20))).toEqual([[D(10).getTime(), D(11).getTime()]]);
  });
  it('counts nothing for a window canceled before it started', () => {
    expect(mergedIntervals([w(1, 10, 14, 9)], D(20))).toEqual([]);
    expect(mergedIntervals([w(1, 10, 14, 10)], D(20))).toEqual([]);
  });
  it('counts nothing for scheduled windows', () => {
    expect(mergedIntervals([w(1, 10, 14)], D(10))).toEqual([]);
  });
});
