import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openDb } from './db.js';
import { startEscalationWorker } from './escalation-worker.js';
import { logSmsSender } from './sms.js';
import { startBudgetAlertWorker } from './budget-alert-worker.js';
import { startMaintenanceWorker } from './maintenance-worker.js';
import { startWebhookWorker } from './webhook-worker.js';
import { DEFAULT_BURN_THRESHOLD } from './budget-alerts.js';
import { nonNegativeInt, positiveInt, positiveNumber } from './rate-limit.js';

const db = openDb(process.env.DB_PATH ?? 'tidepool.sqlite');
const port = Number(process.env.PORT ?? 3000);

const rateLimit = {
  max: positiveInt(process.env.RATE_LIMIT_MAX, 100),
  windowMs: positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000),
};

const burnThreshold = positiveNumber(process.env.SLO_BURN_THRESHOLD, DEFAULT_BURN_THRESHOLD);

serve({ fetch: createApp(db, { rateLimit, sloBurnThreshold: burnThreshold, webhookTimeoutMs: positiveInt(process.env.WEBHOOK_TIMEOUT_MS, 10000) }).fetch, port }, (info) => {
  console.log(`tidepool api listening on :${info.port}`);
});

const tickMs = nonNegativeInt(process.env.ESCALATION_TICK_MS, 30000);
const worker = tickMs > 0 ? startEscalationWorker(db, { intervalMs: tickMs, sms: logSmsSender }) : undefined;
console.log(
  worker
    ? `escalation worker started (interval ${tickMs}ms)`
    : 'escalation worker disabled',
);

const budgetTickMs = nonNegativeInt(process.env.BUDGET_ALERT_TICK_MS, 30000);
const budgetWorker =
  budgetTickMs > 0 ? startBudgetAlertWorker(db, { intervalMs: budgetTickMs, threshold: burnThreshold }) : undefined;
console.log(
  budgetWorker
    ? `budget alert worker started (interval ${budgetTickMs}ms)`
    : 'budget alert worker disabled',
);

const maintenanceTickMs = nonNegativeInt(process.env.MAINTENANCE_TICK_MS, 30000);
const maintenanceWorker =
  maintenanceTickMs > 0 ? startMaintenanceWorker(db, { intervalMs: maintenanceTickMs }) : undefined;
console.log(
  maintenanceWorker
    ? `maintenance worker started (interval ${maintenanceTickMs}ms)`
    : 'maintenance worker disabled',
);

const webhookTickMs = nonNegativeInt(process.env.WEBHOOK_TICK_MS, 5000);
const webhookWorker =
  webhookTickMs > 0
    ? startWebhookWorker(db, {
        intervalMs: webhookTickMs,
        timeoutMs: positiveInt(process.env.WEBHOOK_TIMEOUT_MS, 10000),
        maxAttempts: positiveInt(process.env.WEBHOOK_MAX_ATTEMPTS, 6),
      })
    : undefined;
console.log(
  webhookWorker
    ? `webhook worker started (interval ${webhookTickMs}ms)`
    : 'webhook worker disabled',
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    worker?.stop();
    budgetWorker?.stop();
    maintenanceWorker?.stop();
    webhookWorker?.stop();
    process.exit(0);
  });
}
