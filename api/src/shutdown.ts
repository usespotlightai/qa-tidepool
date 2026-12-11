import type { Server } from 'node:http';
import type { Http2SecureServer, Http2Server } from 'node:http2';
import type { Db } from './db.js';

export type ServerType = Server | Http2Server | Http2SecureServer;

type ServerLike = {
  close(cb: (err?: Error) => void): void;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
};

type ServerWithCloseAllConnections = ServerLike & {
  closeAllConnections(): void;
};

type ServerWithCloseIdleConnections = ServerLike & {
  closeIdleConnections(): void;
};

function hasCloseAllConnections(
  server: ServerLike,
): server is ServerWithCloseAllConnections {
  return 'closeAllConnections' in server;
}

function hasCloseIdleConnections(
  server: ServerLike,
): server is ServerWithCloseIdleConnections {
  return 'closeIdleConnections' in server;
}

export type Worker = {
  stop(): void | Promise<void>;
};

export type ShutdownOptions = {
  server: ServerLike;
  db: Db;
  workers: Worker[];
  timeoutMs: number;
  exit: (code: number) => void;
  log: (data: Record<string, unknown>) => void;
};

export function createShutdown({
  server,
  db,
  workers,
  timeoutMs,
  exit,
  log,
}: ShutdownOptions) {
  let isShuttingDown = false;
  let shutdownTimer: NodeJS.Timeout | null = null;

  async function shutdown(signal: string): Promise<void> {
    if (isShuttingDown) {
      log({ event: 'shutdown.already_in_progress', signal });
      return;
    }

    isShuttingDown = true;
    const startTime = Date.now();

    try {
      log({ event: 'shutdown.start', signal });

      // Start the force timer
      shutdownTimer = setTimeout(() => {
        log({ event: 'shutdown.timeout' });
        if (hasCloseAllConnections(server)) {
          server.closeAllConnections();
        }
        exit(1);
      }, timeoutMs);

      // Don't unref the timeout - we want it to fire if close hangs
      if (!shutdownTimer.unref) {
        shutdownTimer.ref();
      }

      // Stop accepting connections
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      // Close idle connections immediately
      if (hasCloseIdleConnections(server)) {
        server.closeIdleConnections();
      }

      // Stop workers and wait for in-flight work
      const stopPromises: Promise<void>[] = [];
      for (const worker of workers) {
        const result = worker.stop();
        if (result instanceof Promise) {
          stopPromises.push(result);
        }
      }
      await Promise.all(stopPromises);

      // Close the database
      try {
        db.close();
      } catch (err) {
        log({
          event: 'shutdown.db_close_error',
          message: err instanceof Error ? err.message : String(err),
        });
        if (shutdownTimer) clearTimeout(shutdownTimer);
        exit(1);
        return;
      }

      // Clear the timeout and log success
      if (shutdownTimer) clearTimeout(shutdownTimer);
      const duration = Date.now() - startTime;
      log({ event: 'shutdown.complete', duration_ms: duration });
      exit(0);
    } catch (err) {
      log({
        event: 'shutdown.error',
        message: err instanceof Error ? err.message : String(err),
      });
      if (shutdownTimer) clearTimeout(shutdownTimer);
      exit(1);
    }
  }

  return shutdown;
}
