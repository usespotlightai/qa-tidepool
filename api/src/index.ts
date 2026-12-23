import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openDb } from './db.js';
import { version } from './version.js';
import { startEscalationWorker } from './escalation-worker.js';
import { logSmsSender } from './sms.js';
import { logEmailSender } from './email.js';
import { startBudgetAlertWorker } from './budget-alert-worker.js';
import { startMaintenanceWorker } from './maintenance-worker.js';
import { startRetentionWorker } from './retention-worker.js';
import { startWebhookWorker } from './webhook-worker.js';
import { DEFAULT_BURN_THRESHOLD } from './budget-alerts.js';
import { assertKeyForExistingWebhooks, createSecretBox, migrateWebhookSecrets, parseKey, parsePreviousKey, assertPreviousKeyConfig, reencryptSecrets } from './webhook-secrets.js';
import { nonNegativeInt, parseTrustedProxies, positiveInt, positiveNumber } from './rate-limit.js';
import { createShutdown } from './shutdown.js';
import { parsePort } from './port.js';
import { createErrorReporter } from './error-reports.js';

let port: number;
try {
  port = parsePort(process.env.PORT);
} catch (err) {
  console.error(JSON.stringify({ event: 'config.port_invalid', level: 'fatal' }));
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const db = openDb(process.env.DB_PATH ?? 'tidepool.sqlite');
let secretKey: Buffer | null = null;
let previousKey: Buffer | null = null;
try {
  secretKey = process.env.TIDEPOOL_SECRET_KEY ? parseKey(process.env.TIDEPOOL_SECRET_KEY) : null;
  previousKey = parsePreviousKey(process.env.TIDEPOOL_SECRET_KEY_PREVIOUS);
  assertPreviousKeyConfig(secretKey, previousKey);
  assertKeyForExistingWebhooks(db, secretKey);
} catch (err) {
  const invalid = err instanceof Error && err.message.startsWith('TIDEPOOL_SECRET_KEY_PREVIOUS must');
  console.error(JSON.stringify({ event: invalid ? 'webhook.secret_key_invalid' : 'webhook.secret_key_missing', level: 'fatal' }));
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const secrets = createSecretBox(secretKey, previousKey);
if (secretKey) {
  console.log(JSON.stringify({ event: 'webhook.secrets_migrated', count: migrateWebhookSecrets(db, secrets) }));
  console.log(JSON.stringify({ event: 'secrets.reencrypted', ...reencryptSecrets(db, secrets) }));
}

const trustedProxies = parseTrustedProxies(process.env.TRUSTED_PROXIES);
console.log(JSON.stringify({ event: 'rate_limit.trusted_proxies', count: trustedProxies.count }));

const rateLimit = {
  trustedProxies,
  max: positiveInt(process.env.RATE_LIMIT_MAX, 100),
  windowMs: positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000),
};

const burnThreshold = positiveNumber(process.env.SLO_BURN_THRESHOLD, DEFAULT_BURN_THRESHOLD);

const server = serve({ fetch: createApp(db, { reportError: createErrorReporter(process.env), secretKey: secretKey ?? undefined, previousSecretKey: previousKey ?? undefined, rateLimit, sloBurnThreshold: burnThreshold, webhookTimeoutMs: positiveInt(process.env.WEBHOOK_TIMEOUT_MS, 10000) }).fetch, port }, (info) => {
  console.log(`tidepool api listening on :${info.port} version=${version}${process.env.SENTRY_RELEASE ? ` release=${process.env.SENTRY_RELEASE}` : ''}`);
});

const tickMs = nonNegativeInt(process.env.ESCALATION_TICK_MS, 30000);
const worker = tickMs > 0 ? startEscalationWorker(db, {
      intervalMs: tickMs,
      sms: logSmsSender,
      notify: { box: secrets, email: logEmailSender, timeoutMs: positiveInt(process.env.WEBHOOK_TIMEOUT_MS, 10000) },
    }) : undefined;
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

const DEFAULT_RETENTION_DAYS = 365;
const retentionDays = positiveInt(process.env.TIDEPOOL_RETENTION_DAYS, DEFAULT_RETENTION_DAYS);
if (process.env.TIDEPOOL_RETENTION_DAYS !== undefined && String(retentionDays) !== process.env.TIDEPOOL_RETENTION_DAYS) {
  console.warn(
    JSON.stringify({ event: 'retention_days_invalid', value: process.env.TIDEPOOL_RETENTION_DAYS, using: retentionDays }),
  );
}
const retentionTickMs = nonNegativeInt(process.env.RETENTION_TICK_MS, 3600000);
const retentionWorker =
  retentionTickMs > 0 ? startRetentionWorker(db, { intervalMs: retentionTickMs, retentionDays }) : undefined;
console.log(
  retentionWorker
    ? `retention worker started (retention ${retentionDays} days, interval ${retentionTickMs}ms)`
    : 'retention worker disabled',
);

const webhookTickMs = nonNegativeInt(process.env.WEBHOOK_TICK_MS, 5000);
const webhookWorker =
  webhookTickMs > 0
    ? startWebhookWorker(db, {
        intervalMs: webhookTickMs,
        secrets,
        timeoutMs: positiveInt(process.env.WEBHOOK_TIMEOUT_MS, 10000),
        maxAttempts: positiveInt(process.env.WEBHOOK_MAX_ATTEMPTS, 6),
      })
    : undefined;
console.log(
  webhookWorker
    ? `webhook worker started (interval ${webhookTickMs}ms)`
    : 'webhook worker disabled',
);

const shutdownTimeoutMs = positiveInt(process.env.SHUTDOWN_TIMEOUT_MS, 8000);
const workers = [worker, budgetWorker, maintenanceWorker, retentionWorker, webhookWorker].filter(
  (w): w is { stop(): void | Promise<void> } => w !== undefined
);

const shutdown = createShutdown({
  server,
  db,
  workers,
  timeoutMs: shutdownTimeoutMs,
  exit: process.exit,
  log: (data) => console.log(JSON.stringify(data)),
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal));
}
