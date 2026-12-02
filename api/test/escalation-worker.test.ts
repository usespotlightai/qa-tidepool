import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import * as escalate from '../src/escalate.js';
import { startEscalationWorker } from '../src/escalation-worker.js';

describe('startEscalationWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('runs at start and each interval, passing the injected now', () => {
    const spy = vi.spyOn(escalate, 'runEscalations').mockReturnValue(0);
    const t = new Date('2026-01-01T00:00:00Z');
    const db = openDb(':memory:');
    const w = startEscalationWorker(db, { intervalMs: 1000, now: () => t });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(db, t, undefined, undefined);
    vi.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(2000);
    expect(spy).toHaveBeenCalledTimes(4);
    w.stop();
  });

  it('stop() ends the loop, leaves no timers, and is safe twice', () => {
    const spy = vi.spyOn(escalate, 'runEscalations').mockReturnValue(0);
    const w = startEscalationWorker(openDb(':memory:'), { intervalMs: 1000 });
    expect(vi.getTimerCount()).toBe(1);
    w.stop();
    w.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reports a thrown run and keeps ticking', () => {
    const boom = new Error('boom');
    const spy = vi
      .spyOn(escalate, 'runEscalations')
      .mockImplementationOnce(() => {
        throw boom;
      })
      .mockReturnValue(0);
    const onError = vi.fn();
    const w = startEscalationWorker(openDb(':memory:'), { intervalMs: 1000, onError });
    expect(onError).toHaveBeenCalledExactlyOnceWith(boom);
    vi.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it('unrefs its timer', () => {
    vi.spyOn(escalate, 'runEscalations').mockReturnValue(0);
    const unref = vi.fn();
    const real = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      const h = real(fn, ms);
      const orig = h.unref.bind(h);
      h.unref = () => {
        unref();
        return orig();
      };
      return h;
    }) as typeof setInterval);
    startEscalationWorker(openDb(':memory:'), { intervalMs: 1000 }).stop();
    expect(unref).toHaveBeenCalled();
  });
});
