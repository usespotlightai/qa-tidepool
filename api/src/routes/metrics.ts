import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import {
  computeServiceMetrics,
  type MetricsIncident,
  type MetricsService,
} from '../domain/metrics.js';
import { noStore } from '../http.js';
import { invalidRequest, validateQuery } from '../validation.js';
import type { RegisterFn } from './deps.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  service_id: z.coerce.number().int().positive().optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
});

export function metricsRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', noStore, validateQuery(querySchema), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    if (q.days !== undefined && q.from !== undefined) {
      return invalidRequest(c, [{ code: 'custom', path: ['days'], message: 'days must not be combined with from' }]);
    }
    const toMs = q.to === undefined ? now().getTime() : Date.parse(q.to);
    const fromMs = q.from === undefined ? toMs - (q.days ?? 30) * DAY_MS : Date.parse(q.from);
    if (fromMs > toMs) return invalidRequest(c, [{ code: 'custom', path: ['from'], message: 'from must not be after to' }]);
    // Stored created_at is toISOString() (UTC, Z, ms), so compare normalised strings.
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();

    const services = (
      q.service_id === undefined
        ? db.prepare('SELECT id, name FROM services ORDER BY id').all()
        : db.prepare('SELECT id, name FROM services WHERE id = ? ORDER BY id').all(q.service_id)
    ) as MetricsService[];
    if (q.service_id !== undefined && services.length === 0) {
      console.log(JSON.stringify({ event: 'metrics.service_not_found', service_id: q.service_id }));
      return c.json({ error: `service ${q.service_id} not found` }, 404);
    }

    const params: Array<string | number> = [from, to];
    let serviceClause = '';
    if (q.service_id !== undefined) {
      serviceClause = ' AND service_id = ?';
      params.push(q.service_id);
    }
    const incidents = db
      .prepare(
        `SELECT service_id, created_at, acknowledged_at, resolved_at FROM incidents
         WHERE created_at >= ? AND created_at <= ?${serviceClause}`,
      )
      .all(...params) as MetricsIncident[];

    console.log(
      `metrics.listed from=${from} to=${to} service_id=${q.service_id ?? '-'} days=${q.days ?? '-'} services=${services.length} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.json({
      uptime_seconds: Math.floor(process.uptime()),
      services: computeServiceMetrics(services, incidents),
    });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/metrics', metricsRoutes(d.db, d.now));
};
