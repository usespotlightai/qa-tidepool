import type { Db } from './db.js';
import type { SmsSender } from './sms.js';
import type { NotifyOptions } from './escalation-notify.js';
import { runEscalations } from './escalate.js';

export type EscalationWorkerOptions = {
  intervalMs: number;
  now?: () => Date;
  sms?: SmsSender;
  notify?: NotifyOptions;
  onError?: (err: unknown) => void;
};

function logError(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'escalation_worker_error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export function startEscalationWorker(
  db: Db,
  { intervalMs, now = () => new Date(), onError = logError, sms, notify }: EscalationWorkerOptions,
): { stop(): void } {
  const tick = (): void => {
    try {
      const escalated = runEscalations(db, now(), sms, notify);
      if (escalated > 0) console.log(JSON.stringify({ event: 'escalation_run', escalated }));
    } catch (err) {
      onError(err);
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
