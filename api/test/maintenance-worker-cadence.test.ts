import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import * as events from '../src/maintenance-events.js';
import { startMaintenanceWorker } from '../src/maintenance-worker.js';

// Checks the cadence in virtual time, so it does not depend on runner load.
// Fake timers replace setInterval and setTimeout alike, so a change to how the
// worker schedules itself (e.g. setTimeout chaining) is still caught: a worker
// that drifts, doubles up or stops ticking gives different counts.
describe('startMaintenanceWorker cadence (fake timers)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('ticks once at start and then every interval', () => {
    const spy = vi.spyOn(events, 'emitMaintenanceStarted').mockReturnValue({ emitted: 0, marked: 0 });
    const w = startMaintenanceWorker(openDb(':memory:'), { intervalMs: 20 });
    expect(spy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(19);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(spy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(80);
    expect(spy).toHaveBeenCalledTimes(6);
    w.stop();
  });

  it('stop() halts ticking and leaves no timer', () => {
    const spy = vi.spyOn(events, 'emitMaintenanceStarted').mockReturnValue({ emitted: 0, marked: 0 });
    const w = startMaintenanceWorker(openDb(':memory:'), { intervalMs: 20 });
    vi.advanceTimersByTime(40);
    w.stop();
    const calls = spy.mock.calls.length;
    vi.advanceTimersByTime(100);
    expect(spy).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
  });
});
