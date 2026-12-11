import type { Db } from './db.js';
import type { Resolver } from './webhook-url-guard.js';
import type { SecretBox } from './webhook-secrets.js';
import { deliverOne, dueDeliveryIds } from './webhook-delivery.js';

export type WebhookWorkerOptions = {
  intervalMs: number;
  secrets: SecretBox;
  now?: () => Date;
  fetch?: typeof fetch;
  resolve?: Resolver;
  timeoutMs?: number;
  maxAttempts?: number;
  batchSize?: number;
  onError?: (err: unknown) => void;
};

function logError(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'webhook_worker_error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export function startWebhookWorker(
  db: Db,
  {
    intervalMs,
    secrets,
    now = () => new Date(),
    fetch: fetchFn = fetch,
    resolve,
    timeoutMs = 10_000,
    maxAttempts = 6,
    batchSize = 50,
    onError = logError,
  }: WebhookWorkerOptions,
): { stop(): Promise<void> } {
  const opts = { now, fetch: fetchFn, timeoutMs, maxAttempts, resolve, secrets };
  let running = false;
  let stopped = false;
  let currentTick: Promise<void> = Promise.resolve();
  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      for (const id of dueDeliveryIds(db, now(), batchSize)) {
        if (stopped) break;
        try {
          // Each delivery is claimed (leased) right before its own send, so overlapping ticks skip it.
          const result = await deliverOne(db, id, opts);
          if (!result) continue;
          const { delivery, attempt } = result;
          console.log(
            JSON.stringify({
              event: 'webhook_delivery',
              delivery_id: delivery.id,
              subscription_id: delivery.subscription_id,
              attempt: attempt.attempt,
              outcome: attempt.succeeded ? 'success' : 'failure',
              status_code: attempt.status_code,
              ...(attempt.error?.startsWith('webhook target refused') ? { refused: true } : {}),
            }),
          );
          if (delivery.status === 'failed') {
            console.error(
              JSON.stringify({
                event: 'webhook_delivery_failed',
                delivery_id: delivery.id,
                subscription_id: delivery.subscription_id,
                attempts: delivery.attempt_count,
                error: attempt.error,
              }),
            );
          }
        } catch (err) {
          onError(err);
        }
      }
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  };
  void (currentTick = tick());
  const timer = setInterval(() => void (currentTick = tick()), intervalMs);
  timer.unref();
  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await currentTick;
    },
  };
}
