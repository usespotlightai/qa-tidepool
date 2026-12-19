import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { computeSlo, type SloIncident } from '../domain/slo.js';
import { parseId, rejectRepeatedQuery, validateQuery } from '../validation.js';
import { etagMatches, weakEtag } from '../etag.js';
import {
  evaluateBudgetAlerts,
  countAlerts,
  getOpenAlert,
  listAlerts,
  loadMaintenanceIntervals,
  loadSloIncidents,
  type IncidentRow,
  type SloService,
} from '../budget-alerts.js';
import { corpSameOrigin, echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import type { RegisterFn } from './deps.js';

export const MAX_SLO_LIMIT = 100;
const LIMIT_MESSAGE = `limit must be between 1 and ${MAX_SLO_LIMIT}`;
export const MAX_SLO_OFFSET = 10000;
const OFFSET_MESSAGE = `offset must be between 0 and ${MAX_SLO_OFFSET}`;

const offsetSchema = z.coerce.number().int(OFFSET_MESSAGE).min(0, OFFSET_MESSAGE).max(MAX_SLO_OFFSET, OFFSET_MESSAGE).optional();

const listQuerySchema = z.object({
  limit: z.coerce.number().int(LIMIT_MESSAGE).min(1, LIMIT_MESSAGE).max(MAX_SLO_LIMIT, LIMIT_MESSAGE).optional(),
  offset: offsetSchema,
  order: z.enum(['asc', 'desc']).optional(),
  team: z.string().min(1).optional(),
  alerting: z.literal('true').optional(),
}).strict();

// services has no created_at; AUTOINCREMENT ids only grow, so id is creation order.
const ORDER_SQL = {
  default: 'ORDER BY lower(name), id',
  asc: 'ORDER BY id ASC',
  desc: 'ORDER BY id DESC',
} as const;

const alertsQuery = z.strictObject({
  limit: z.coerce.number().int(LIMIT_MESSAGE).min(1, LIMIT_MESSAGE).max(MAX_SLO_LIMIT, LIMIT_MESSAGE).optional(),
  offset: offsetSchema,
  since: z.string().datetime({ offset: true }).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

export function sloRoutes(db: Db, now: () => Date, threshold: number): Hono {
  const app = new Hono();

  const alertOf = (serviceId: number) => {
    const a = getOpenAlert(db, serviceId);
    return a
      ? { id: a.id, triggered_at: a.triggered_at, burn_rate_1h: a.burn_rate_1h, threshold: a.threshold }
      : null;
  };

  const report = (service: SloService, incidents: SloIncident[], maintenance: [number, number][], at: Date) => {
    const r = computeSlo({ target: service.slo_target, incidents, now: at, maintenance });
    return {
      service_id: service.id,
      service_name: service.name,
      window_days: r.window_days,
      slo_target: r.target,
      availability_percent: r.availability_percent,
      error_budget: {
        total_seconds: r.budget_total_seconds,
        used_seconds: r.budget_used_seconds,
        remaining_seconds: r.budget_remaining_seconds,
      },
      burn_rate: { '1h': r.burn_rate_1h, '6h': r.burn_rate_6h },
      alert: alertOf(service.id),
    };
  };

  app.use('/slo', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  });

  app.get('/slo', noStore, corpSameOrigin, frameDeny, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('slo.list_rejected'), validateQuery(listQuerySchema), (c) => {
    const startedAt = performance.now();
    const { limit, offset, order, team, alerting } = c.req.valid('query');
    const at = now();
    evaluateBudgetAlerts(db, at, threshold);
    const conditions = ['archived_at IS NULL'];
    const bound: string[] = [];
    if (team !== undefined) {
      conditions.push('owner_team = ?');
      bound.push(team);
    }
    // At most one open alert per service (idx_budget_alerts_open), so EXISTS cannot duplicate rows.
    if (alerting) conditions.push('EXISTS (SELECT 1 FROM budget_alerts a WHERE a.service_id = services.id AND a.resolved_at IS NULL)');
    const where = ` WHERE ${conditions.join(' AND ')}`;
    const sql = `SELECT id, name, slo_target FROM services${where} ${ORDER_SQL[order ?? 'default']}`;
    // SQLite needs a LIMIT before OFFSET; -1 means no limit.
    const services = (offset
      ? db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...bound, limit ?? -1, offset)
      : limit === undefined ? db.prepare(sql).all(...bound) : db.prepare(`${sql} LIMIT ?`).all(...bound, limit)) as SloService[];
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM services${where}`).get(...bound) as { total: number };
    c.header('X-Total-Count', String(total));
    const byService = new Map<number, IncidentRow[]>();
    for (const i of loadSloIncidents(db, at)) {
      const list = byService.get(i.service_id);
      if (list) list.push(i);
      else byService.set(i.service_id, [i]);
    }
    const maintenance = loadMaintenanceIntervals(db, at);
    const body = JSON.stringify(services.map((s) => report(s, byService.get(s.id) ?? [], maintenance.get(s.id) ?? [], at)));
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.info(`slo.not_modified returned=${services.length} total=${total}`);
      return c.body(null, 304, { ETag: etag, 'Content-Language': 'en' });
    }
    console.info(`slo.list limit=${limit ?? '-'} offset=${offset ?? '-'} order=${order ?? '-'} team=${team ?? '-'} alerting=${alerting ?? '-'} count=${services.length} total=${total} ms=${Math.round(performance.now() - startedAt)}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'Content-Language': 'en' });
  });

  // A non-numeric id never matches a service, so it is a plain 404.
  app.get('/services/:id/slo', noStore, noSniff, frameDeny, (c) => {
    const id = parseId(c.req.param('id'));
    const service = id !== undefined
      ? (db.prepare('SELECT id, name, slo_target FROM services WHERE id = ?').get(id) as
          | SloService
          | undefined)
      : undefined;
    if (!service) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const at = now();
    evaluateBudgetAlerts(db, at, threshold, service.id);
    const maintenance = loadMaintenanceIntervals(db, at, service.id).get(service.id) ?? [];
    const body = JSON.stringify(report(service, loadSloIncidents(db, at, service.id), maintenance, at));
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.info(`slo.not_modified service_id=${service.id}`);
      return c.body(null, 304, { ETag: etag });
    }
    console.info(`slo.report service_id=${service.id}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag });
  });

  app.get('/services/:id/alerts', noStore, noSniff, corpSameOrigin, referrerPolicy, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('alerts.list_rejected'), validateQuery(alertsQuery), (c) => {
    const startedAt = performance.now();
    const { since, order, limit, offset } = c.req.valid('query');
    const sinceDate = since === undefined ? undefined : new Date(since);
    const id = parseId(c.req.param('id'));
    const exists = id !== undefined && db.prepare('SELECT 1 FROM services WHERE id = ?').get(id);
    if (id === undefined || !exists) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const alerts = listAlerts(db, id, sinceDate, order, limit, offset);
    // With a limit or offset, X-Total-Count is the number matching `since` before either, as on GET /slo.
    const total = limit === undefined && !offset ? alerts.length : countAlerts(db, id, sinceDate);
    console.log(`alerts.list service_id=${id} since=${sinceDate?.toISOString() ?? '-'} order=${order ?? '-'} limit=${limit ?? '-'} offset=${offset ?? '-'} count=${alerts.length} total=${total} ms=${Math.round(performance.now() - startedAt)}`);
    const body = JSON.stringify(alerts);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`alerts.not_modified service_id=${id} count=${alerts.length}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/', sloRoutes(d.db, d.now, d.sloBurnThreshold));
};
