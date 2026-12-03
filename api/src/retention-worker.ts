import type { Db } from './db.js';
import { pruneResolvedIncidents, retentionCutoff } from './retention.js';

export type RetentionWorkerOptions = {
  intervalMs: number;
  retentionDays: number;
  now?: () => Date;
  onError?: (err: unknown) => void;
};

function logError(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'retention_worker_error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export function startRetentionWorker(
  db: Db,
  { intervalMs, retentionDays, now = () => new Date(), onError = logError }: RetentionWorkerOptions,
): { stop(): void } {
  const tick = (): void => {
    try {
      const at = now();
      const { pruned } = pruneResolvedIncidents(db, at, retentionDays);
      if (pruned > 0) {
        console.log(JSON.stringify({ event: 'retention_pruned', pruned, cutoff: retentionCutoff(at, retentionDays) }));
      }
    } catch (err) {
      onError(err);
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
