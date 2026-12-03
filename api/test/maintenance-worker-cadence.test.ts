import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import * as events from '../src/maintenance-events.js';
import { startMaintenanceWorker } from '../src/maintenance-worker.js';

// Checks the real cadence end to end, without fake timers, so a change to how
// the worker schedules itself (e.g. setTimeout chaining) is caught.
describe('startMaintenanceWorker cadence (real timers)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ticks once at start and then every interval', async () => {
    const spy = vi.spyOn(events, 'emitMaintenanceStarted').mockReturnValue({ emitted: 0, marked: 0 });
    const w = startMaintenanceWorker(openDb(':memory:'), { intervalMs: 20 });
    await new Promise((r) => setTimeout(r, 110));
    w.stop();
    expect(spy).toHaveBeenCalledTimes(6);
  });
});
