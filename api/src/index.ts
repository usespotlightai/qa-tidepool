import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openDb } from './db.js';
import { startEscalationWorker } from './escalation-worker.js';
import { nonNegativeInt, positiveInt } from './rate-limit.js';

const db = openDb(process.env.DB_PATH ?? 'tidepool.sqlite');
const port = Number(process.env.PORT ?? 3000);

const rateLimit = {
  max: positiveInt(process.env.RATE_LIMIT_MAX, 100),
  windowMs: positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000),
};

serve({ fetch: createApp(db, { rateLimit }).fetch, port }, (info) => {
  console.log(`tidepool api listening on :${info.port}`);
});

const tickMs = nonNegativeInt(process.env.ESCALATION_TICK_MS, 30000);
const worker = tickMs > 0 ? startEscalationWorker(db, { intervalMs: tickMs }) : undefined;
console.log(
  worker
    ? `escalation worker started (interval ${tickMs}ms)`
    : 'escalation worker disabled',
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    worker?.stop();
    process.exit(0);
  });
}
