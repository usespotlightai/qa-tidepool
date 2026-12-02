import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Db } from './db.js';
import { incidentsRoutes } from './routes/incidents.js';
import { incidentExportRoutes } from './routes/incident-export.js';
import { timelineRoutes } from './routes/timeline.js';
import { publicUpdatesRoutes } from './routes/public-updates.js';
import { escalationsRoutes } from './routes/escalations.js';
import { actionItemsRoutes } from './routes/action-items.js';
import { postmortemsRoutes } from './routes/postmortems.js';
import { DEFAULT_BURN_THRESHOLD } from './budget-alerts.js';
import { sloRoutes } from './routes/slo.js';
import { oncallRoutes } from './routes/oncall.js';
import { servicesRoutes } from './routes/services.js';
import { maintenanceRoutes } from './routes/maintenance.js';
import { publicRoutes } from './routes/public.js';
import { metricsRoutes } from './routes/metrics.js';
import { reportsResponseTimesRoutes } from './routes/reports-response-times.js';
import { reportsWeeklyRoutes } from './routes/reports-weekly.js';
import { reportsVolumeRoutes } from './routes/reports-volume.js';
import type { Resolver } from './webhook-url-guard.js';
import { webhooksRoutes } from './routes/webhooks.js';
import { channelsRoutes } from './routes/channels.js';
import { webhookDeliveriesRoutes } from './routes/webhook-deliveries.js';
import { healthzRoutes } from './routes/healthz.js';
import { reportsIncidentsCsvRoutes } from './routes/reports-incidents-csv.js';
import { probesRoutes } from './routes/probes.js';
import { createSecretBox, SecretKeyMissingError } from './webhook-secrets.js';
import { rateLimit } from './rate-limit.js';
import { version } from './version.js';

export function createApp(
  db: Db,
  opts: { now?: () => Date; rateLimit?: { max: number; windowMs: number }; sloBurnThreshold?: number; webhookFetch?: typeof fetch; webhookResolve?: Resolver; webhookTimeoutMs?: number; secretKey?: Buffer } = {},
): Hono {
  const app = new Hono();
  const now = opts.now ?? (() => new Date());
  const secrets = createSecretBox(opts.secretKey ?? null);
  if (opts.rateLimit) app.use('*', rateLimit({ ...opts.rateLimit, now }));
  app.get('/health', (c) => c.json({ ok: true, status: 'ok', version }));
  app.route('/healthz', healthzRoutes(db));
  app.route('/services', servicesRoutes(db, now));
  app.route('/incidents', incidentsRoutes(db, now));
  app.route('/incidents', timelineRoutes(db));
  app.route('/incidents', incidentExportRoutes(db, now));
  app.route('/incidents', publicUpdatesRoutes(db, now));
  app.route('/incidents', escalationsRoutes(db));
  app.route('/', postmortemsRoutes(db, now));
  app.route('/', actionItemsRoutes(db, now));
  app.route('/', sloRoutes(db, now, opts.sloBurnThreshold ?? DEFAULT_BURN_THRESHOLD));
  app.route('/', maintenanceRoutes(db, now));
  app.route('/public', publicRoutes(db, now));
  app.route('/metrics', metricsRoutes(db));
  app.route('/reports/response-times', reportsResponseTimesRoutes(db, now));
  app.route('/reports/volume', reportsVolumeRoutes(db, now));
  app.route('/reports/incidents.csv', reportsIncidentsCsvRoutes(db));
  app.route('/reports/weekly', reportsWeeklyRoutes(db, now));
  app.route('/probes', probesRoutes(db, now));
  app.route('/oncall', oncallRoutes(db, now));
  app.route('/webhooks', webhooksRoutes(db, now, opts.webhookFetch ?? fetch, secrets, opts.webhookResolve));
  app.route('/webhooks', webhookDeliveriesRoutes(db, now, { timeoutMs: opts.webhookTimeoutMs }));
  app.route('/teams', channelsRoutes(db, now, secrets));
  app.notFound((c) => c.json({ error: 'not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof SecretKeyMissingError) return c.json({ error: err.message }, 503);
    console.error(err);
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}
