import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import {
  computeServiceMetrics,
  type MetricsIncident,
  type MetricsService,
} from '../domain/metrics.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  service_id: z.coerce.number().int().positive().optional(),
});

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

export function metricsRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', zValidator('query', querySchema, onInvalid), (c) => {
    const q = c.req.valid('query');
    const toMs = q.to === undefined ? Date.now() : Date.parse(q.to);
    const fromMs = q.from === undefined ? toMs - 30 * DAY_MS : Date.parse(q.from);
    if (fromMs > toMs) return c.json({ error: 'from must not be after to' }, 400);
    // Stored created_at is toISOString() (UTC, Z, ms), so compare normalised strings.
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();

    const services = (
      q.service_id === undefined
        ? db.prepare('SELECT id, name FROM services ORDER BY id').all()
        : db.prepare('SELECT id, name FROM services WHERE id = ? ORDER BY id').all(q.service_id)
    ) as MetricsService[];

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

    return c.json(computeServiceMetrics(services, incidents));
  });

  return app;
}
