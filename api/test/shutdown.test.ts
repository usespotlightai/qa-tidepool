import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { Db } from '../src/db.js';
import { openDb } from '../src/db.js';
import { createShutdown, type MockServer } from '../src/shutdown.js';
import { startWebhookWorker } from '../src/webhook-worker.js';
import { testSecrets } from './secret-key.js';

let db: Db;
let server: Server;
let logs: Record<string, unknown>[] = [];

beforeEach(() => {
  db = openDb(':memory:');
  server = createServer();
  logs = [];
});

afterEach(() => {
  server.close(() => {});
  vi.clearAllMocks();
});

describe('createShutdown', () => {
  it('closes server, stops workers, closes db, and exits with 0 on success', async () => {
    let closeCalled = false;
    const mockServer: MockServer = {
      close: (cb: () => void) => {
        closeCalled = true;
        cb();
      },
      closeIdleConnections: vi.fn(),
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn((data: Record<string, unknown>) => logs.push(data));

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    await shutdown('SIGTERM');

    expect(closeCalled).toBe(true);
    expect(mockExit).toHaveBeenCalledWith(0);
    expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'shutdown.start', signal: 'SIGTERM' }));
    expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'shutdown.complete' }));
  });

  it('calls closeIdleConnections if available', async () => {
    const mockExit = vi.fn();
    const mockLog = vi.fn();
    const closeIdleConnections = vi.fn();

    const shutdown = createShutdown({
      server: {
        close: (cb: () => void) => cb(),
        closeIdleConnections,
      } satisfies MockServer,
      db,
      workers: [],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    await shutdown('SIGTERM');

    expect(closeIdleConnections).toHaveBeenCalled();
  });

  it('closes server before stopping workers', async () => {
    const callOrder: string[] = [];
    const mockServer: MockServer = {
      close: (cb: () => void) => {
        callOrder.push('server.close');
        cb();
      },
      closeIdleConnections: () => {
        callOrder.push('closeIdleConnections');
      },
    };
    const mockWorker = {
      stop: () => {
        callOrder.push('worker.stop');
      },
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [mockWorker],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    await shutdown('SIGTERM');

    expect(callOrder).toEqual(['server.close', 'closeIdleConnections', 'worker.stop']);
  });

  it('waits for async worker stop() to complete', async () => {
    const callOrder: string[] = [];
    let resolveWorkerStop: () => void = () => {};
    const mockServer: MockServer = {
      close: (cb: () => void) => cb(),
    };
    const mockWorker = {
      stop: () =>
        new Promise<void>((resolve) => {
          callOrder.push('worker.stop called');
          resolveWorkerStop = () => {
            callOrder.push('worker.stop resolved');
            resolve();
          };
        }),
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [mockWorker],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    const shutdownPromise = shutdown('SIGTERM');

    // Give the shutdown promise time to reach the worker stop
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(callOrder).toEqual(['worker.stop called']);
    expect(mockExit).not.toHaveBeenCalled();

    resolveWorkerStop();
    await shutdownPromise;

    expect(callOrder).toEqual(['worker.stop called', 'worker.stop resolved']);
    expect(mockExit).toHaveBeenCalledWith(0);
  });

  it('exits with 1 on timeout', async () => {
    vi.useFakeTimers();
    const mockServer: MockServer = {
      close: () => {
        // Never call the callback - simulate a hanging close
      },
      closeAllConnections: vi.fn(),
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 1000,
      exit: mockExit,
      log: mockLog,
    });

    const shutdownPromise = shutdown('SIGTERM');

    // Advance timers to trigger the timeout
    await vi.advanceTimersByTimeAsync(1100);

    expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ event: 'shutdown.timeout' }));
    expect(mockExit).toHaveBeenCalledWith(1);

    vi.useRealTimers();
  });

  it('calls closeAllConnections on timeout', async () => {
    vi.useFakeTimers();
    const closeAllConnections = vi.fn();
    const mockServer: MockServer = {
      close: () => {
        // Never call the callback - simulate a hanging close
      },
      closeAllConnections,
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 1000,
      exit: mockExit,
      log: mockLog,
    });

    void shutdown('SIGTERM');

    // Advance timers to trigger the timeout
    await vi.advanceTimersByTimeAsync(1100);

    expect(closeAllConnections).toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('exits with 1 and does not close db on timeout', async () => {
    vi.useFakeTimers();
    const dbCloseSpy = vi.spyOn(db, 'close');
    const mockServer: MockServer = {
      close: () => {
        // Never call the callback
      },
      closeAllConnections: vi.fn(),
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 1000,
      exit: mockExit,
      log: mockLog,
    });

    void shutdown('SIGTERM');

    // Advance timers to trigger the timeout
    await vi.advanceTimersByTimeAsync(1100);

    expect(dbCloseSpy).not.toHaveBeenCalled();
    expect(mockExit).toHaveBeenCalledWith(1);

    vi.useRealTimers();
  });

  it('exits with 1 on db close error', async () => {
    const mockServer: MockServer = {
      close: (cb: () => void) => cb(),
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();
    const dbCloseSpy = vi.spyOn(db, 'close').mockImplementation(() => {
      throw new Error('db close failed');
    });

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    await shutdown('SIGTERM');

    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'shutdown.db_close_error',
        message: 'db close failed',
      })
    );
    expect(mockExit).toHaveBeenCalledWith(1);

    dbCloseSpy.mockRestore();
  });

  it('is idempotent - second shutdown call is a no-op', async () => {
    let closeCount = 0;
    const mockServer: MockServer = {
      close: (cb: () => void) => {
        closeCount++;
        cb();
      },
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    await shutdown('SIGTERM');
    expect(closeCount).toBe(1);

    await shutdown('SIGTERM');
    expect(closeCount).toBe(1);

    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'shutdown.already_in_progress' })
    );
  });

  it('records duration in shutdown.complete', async () => {
    vi.useFakeTimers();
    const mockServer: MockServer = {
      close: (cb: () => void) => {
        vi.advanceTimersByTimeAsync(100);
        cb();
      },
    };
    const mockExit = vi.fn();
    const mockLog = vi.fn();

    const shutdown = createShutdown({
      server: mockServer,
      db,
      workers: [],
      timeoutMs: 10000,
      exit: mockExit,
      log: mockLog,
    });

    await shutdown('SIGTERM');

    const completeLog = mockLog.mock.calls.find(
      (call) =>
        call[0] &&
        typeof call[0] === 'object' &&
        (call[0] as Record<string, unknown>).event === 'shutdown.complete'
    );
    expect(completeLog).toBeDefined();
    expect(completeLog![0]).toHaveProperty('duration_ms');
    expect(typeof (completeLog![0] as Record<string, unknown>).duration_ms).toBe('number');

    vi.useRealTimers();
  });

  it('webhook worker: stop() resolves only after in-flight delivery finishes', async () => {
    vi.useFakeTimers();
    const clock = Date.parse('2026-06-01T12:00:00.000Z');
    const fetchMock = vi.fn<typeof fetch>();
    const at = new Date(clock).toISOString();
    const subId = Number(
      db
        .prepare(
          `INSERT INTO webhook_subscriptions (url, secret, event_types, created_at, updated_at)
           VALUES ('https://example.com/h', 'secretsecretsecret', '["incident.created"]', ?, ?)`,
        )
        .run(at, at).lastInsertRowid,
    );

    // Create a pending delivery
    db.prepare(
      `INSERT INTO webhook_events (type, service_id, payload, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run('incident.created', null, '{"sub_id":' + subId + '}', at);
    const deliveryId = Number(
      db
        .prepare(
          `INSERT INTO webhook_deliveries (subscription_id, event_id, next_attempt_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(subId, 1, at, at, at).lastInsertRowid,
    );

    let releaseDelivery: (r: Response) => void = () => {};
    fetchMock.mockImplementation(
      () => new Promise<Response>((r) => (releaseDelivery = r))
    );

    vi.spyOn(console, 'log').mockImplementation(() => {});

    const worker = startWebhookWorker(db, {
      intervalMs: 1000,
      now: () => new Date(clock),
      fetch: fetchMock,
      secrets: testSecrets,
    });

    // Let the first tick start and begin the delivery
    await vi.advanceTimersByTimeAsync(100);

    let stopResolved = false;
    const stopPromise = worker
      .stop()
      .then(() => {
        stopResolved = true;
      });

    // The stop should not resolve yet because the delivery is in progress
    await vi.advanceTimersByTimeAsync(100);
    expect(stopResolved).toBe(false);

    // Now release the fetch to allow the delivery to complete
    releaseDelivery(new Response('ok', { status: 200 }));
    await vi.advanceTimersByTimeAsync(100);

    // Now stop should be resolved
    expect(stopResolved).toBe(true);
    await stopPromise;

    vi.useRealTimers();
  });

});
