import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import * as events from '../src/maintenance-events.js';
import { startMaintenanceWorker } from '../src/maintenance-worker.js';

describe('startMaintenanceWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('ticks at start and each interval with the injected now, and stops', () => {
    const spy = vi.spyOn(events, 'emitMaintenanceStarted').mockReturnValue({ emitted: 0, marked: 0 });
    const t = new Date('2026-01-01T00:00:00Z');
    const db = openDb(':memory:');
    const w = startMaintenanceWorker(db, { intervalMs: 1000, now: () => t });
    expect(spy).toHaveBeenCalledWith(db, t);
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(3);
    w.stop();
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('emits an event from a tick', () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('a', 't')").run();
    db.prepare(
      "INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, created_at, updated_at) VALUES (1, 't', '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z', 'x', 'x')",
    ).run();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    startMaintenanceWorker(db, { intervalMs: 1000, now: () => new Date('2026-01-01T00:00:00Z') }).stop();
    expect((db.prepare('SELECT COUNT(*) AS n FROM webhook_events').get() as { n: number }).n).toBe(1);
  });

  it('reports a thrown tick and keeps ticking', () => {
    const boom = new Error('boom');
    const spy = vi
      .spyOn(events, 'emitMaintenanceStarted')
      .mockImplementationOnce(() => {
        throw boom;
      })
      .mockReturnValue({ emitted: 0, marked: 0 });
    const onError = vi.fn();
    const w = startMaintenanceWorker(openDb(':memory:'), { intervalMs: 1000, onError });
    expect(onError).toHaveBeenCalledExactlyOnceWith(boom);
    vi.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(2);
    w.stop();
  });
});
