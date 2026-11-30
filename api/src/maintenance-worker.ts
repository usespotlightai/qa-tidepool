import type { Db } from './db.js';
import { emitMaintenanceStarted } from './maintenance-events.js';

export type MaintenanceWorkerOptions = {
  intervalMs: number;
  now?: () => Date;
  onError?: (err: unknown) => void;
};

function logError(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'maintenance_worker_error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export function startMaintenanceWorker(
  db: Db,
  { intervalMs, now = () => new Date(), onError = logError }: MaintenanceWorkerOptions,
): { stop(): void } {
  const tick = (): void => {
    try {
      emitMaintenanceStarted(db, now());
    } catch (err) {
      onError(err);
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
