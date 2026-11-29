import type { Db } from './db.js';
import { evaluateBudgetAlerts } from './budget-alerts.js';

export type BudgetAlertWorkerOptions = {
  intervalMs: number;
  threshold: number;
  now?: () => Date;
  onError?: (err: unknown) => void;
};

function logError(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'budget_alert_worker_error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export function startBudgetAlertWorker(
  db: Db,
  { intervalMs, threshold, now = () => new Date(), onError = logError }: BudgetAlertWorkerOptions,
): { stop(): void } {
  const tick = (): void => {
    try {
      evaluateBudgetAlerts(db, now(), threshold);
    } catch (err) {
      onError(err);
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
