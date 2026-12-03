import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import * as retention from '../src/retention.js';
import { startRetentionWorker } from '../src/retention-worker.js';

describe('startRetentionWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('ticks at start and each interval with the injected now, and stops', () => {
    const spy = vi.spyOn(retention, 'pruneResolvedIncidents').mockReturnValue({ pruned: 0 });
    const t = new Date('2026-01-01T00:00:00Z');
    const db = openDb(':memory:');
    const w = startRetentionWorker(db, { intervalMs: 1000, retentionDays: 30, now: () => t });
    expect(spy).toHaveBeenCalledWith(db, t, 30);
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(3);
    w.stop();
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('logs retention_pruned when something was pruned', () => {
    vi.spyOn(retention, 'pruneResolvedIncidents').mockReturnValue({ pruned: 2 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const w = startRetentionWorker(openDb(':memory:'), {
      intervalMs: 1000,
      retentionDays: 1,
      now: () => new Date('2026-01-02T00:00:00.000Z'),
    });
    w.stop();
    expect(JSON.parse(log.mock.calls[0]?.[0] as string)).toEqual({
      event: 'retention_pruned',
      pruned: 2,
      cutoff: '2026-01-01T00:00:00.000Z',
    });
  });

  it('reports errors to onError', () => {
    const err = new Error('boom');
    vi.spyOn(retention, 'pruneResolvedIncidents').mockImplementation(() => {
      throw err;
    });
    const onError = vi.fn();
    const w = startRetentionWorker(openDb(':memory:'), { intervalMs: 1000, retentionDays: 1, onError });
    w.stop();
    expect(onError).toHaveBeenCalledWith(err);
  });
});
