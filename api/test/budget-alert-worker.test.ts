import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import * as alerts from '../src/budget-alerts.js';
import { startBudgetAlertWorker } from '../src/budget-alert-worker.js';

describe('startBudgetAlertWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('evaluates at start and each interval with the injected now and threshold', () => {
    const spy = vi.spyOn(alerts, 'evaluateBudgetAlerts').mockReturnValue({ opened: 0, resolved: 0 });
    const t = new Date('2026-01-01T00:00:00Z');
    const db = openDb(':memory:');
    const w = startBudgetAlertWorker(db, { intervalMs: 1000, threshold: 5, now: () => t });
    expect(spy).toHaveBeenCalledWith(db, t, 5);
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(3);
    w.stop();
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('opens an alert from a tick', () => {
    const db = openDb(':memory:');
    const t = new Date('2026-06-30T12:00:00.000Z');
    const id = Number(db.prepare("INSERT INTO services (name, owner_team) VALUES ('a', 't')").run().lastInsertRowid);
    db.prepare("INSERT INTO incidents (service_id, title, severity, status, created_at) VALUES (?, 't', 'SEV1', 'triggered', ?)").run(
      id,
      new Date(t.getTime() - 1_800_000).toISOString(),
    );
    startBudgetAlertWorker(db, { intervalMs: 1000, threshold: 14.4, now: () => t }).stop();
    expect(alerts.listAlerts(db, id)).toHaveLength(1);
  });

  it('reports a thrown evaluation and keeps ticking', () => {
    const boom = new Error('boom');
    const spy = vi
      .spyOn(alerts, 'evaluateBudgetAlerts')
      .mockImplementationOnce(() => {
        throw boom;
      })
      .mockReturnValue({ opened: 0, resolved: 0 });
    const onError = vi.fn();
    const w = startBudgetAlertWorker(openDb(':memory:'), { intervalMs: 1000, threshold: 14.4, onError });
    expect(onError).toHaveBeenCalledExactlyOnceWith(boom);
    vi.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(2);
    w.stop();
  });
});
