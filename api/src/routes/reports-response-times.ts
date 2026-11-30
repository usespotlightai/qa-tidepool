import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import { loadMaintenanceIntervals } from '../budget-alerts.js';
import {
  computeResponseTimes,
  type ResponseTimesIncident,
  type ResponseTimesService,
} from '../domain/response-times.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  team: z.string().min(1).optional(),
  service_id: z.coerce.number().int().positive().optional(),
});

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

export function reportsResponseTimesRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', zValidator('query', querySchema, onInvalid), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const toMs = q.to === undefined ? now().getTime() : Date.parse(q.to);
    const fromMs = q.from === undefined ? toMs - 30 * DAY_MS : Date.parse(q.from);
    if (fromMs > toMs) return c.json({ error: 'from must not be after to' }, 400);
    // Stored created_at is toISOString() (UTC, Z, ms), so compare normalised strings.
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();

    const where: string[] = [];
    const sParams: Array<string | number> = [];
    if (q.team !== undefined) {
      where.push('owner_team = ?');
      sParams.push(q.team);
    }
    if (q.service_id !== undefined) {
      where.push('id = ?');
      sParams.push(q.service_id);
    }
    const services = db
      .prepare(
        `SELECT id, name, owner_team FROM services${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id`,
      )
      .all(...sParams) as ResponseTimesService[];

    let incidents: ResponseTimesIncident[] = [];
    if (services.length > 0) {
      const ids = services.map((s) => s.id);
      incidents = db
        .prepare(
          `SELECT service_id, created_at, acknowledged_at, resolved_at FROM incidents
           WHERE created_at >= ? AND created_at <= ? AND service_id IN (${ids.map(() => '?').join(',')})`,
        )
        .all(from, to, ...ids) as ResponseTimesIncident[];
    }

    const maintenance = loadMaintenanceIntervals(db, now(), q.service_id, new Date(fromMs));
    const report = computeResponseTimes({ services, incidents, maintenance });
    console.log(
      `reports.response_times from=${from} to=${to} team=${q.team ?? ''} service_id=${q.service_id ?? ''} services=${services.length} incidents=${incidents.length} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.json({ from, to, ...report });
  });

  return app;
}
