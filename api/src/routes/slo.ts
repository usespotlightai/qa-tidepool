import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { computeSlo, WINDOW_DAYS, type SloIncident } from '../domain/slo.js';

const idSchema = z.object({ id: z.coerce.number().int().positive() });

type SloService = { id: number; name: string; slo_target: number };
type IncidentRow = SloIncident & { service_id: number };

const DAY_MS = 24 * 3_600_000;

export function sloRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const report = (service: SloService, incidents: SloIncident[], at: Date) => {
    const r = computeSlo({ target: service.slo_target, incidents, now: at });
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
    };
  };

  // SEV1/SEV2 incidents whose interval can touch the window. Timestamps are toISOString()
  // text, so string comparison is chronological; computeSlo clips exactly.
  const loadIncidents = (at: Date, serviceId?: number): IncidentRow[] => {
    const windowStart = new Date(at.getTime() - WINDOW_DAYS * DAY_MS).toISOString();
    const params: (string | number)[] = [at.toISOString(), windowStart];
    let sql = `SELECT service_id, severity, created_at, resolved_at FROM incidents
      WHERE severity IN ('SEV1', 'SEV2') AND created_at < ? AND (resolved_at IS NULL OR resolved_at >= ?)`;
    if (serviceId !== undefined) {
      sql += ' AND service_id = ?';
      params.push(serviceId);
    }
    return db.prepare(sql).all(...params) as IncidentRow[];
  };

  app.get('/slo', (c) => {
    const at = now();
    const services = db.prepare('SELECT id, name, slo_target FROM services ORDER BY id').all() as SloService[];
    const byService = new Map<number, IncidentRow[]>();
    for (const i of loadIncidents(at)) {
      const list = byService.get(i.service_id);
      if (list) list.push(i);
      else byService.set(i.service_id, [i]);
    }
    return c.json(services.map((s) => report(s, byService.get(s.id) ?? [], at)));
  });

  // A non-numeric id never matches a service, so it is a plain 404.
  app.get('/services/:id/slo', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const service = parsed.success
      ? (db.prepare('SELECT id, name, slo_target FROM services WHERE id = ?').get(parsed.data.id) as
          | SloService
          | undefined)
      : undefined;
    if (!service) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const at = now();
    return c.json(report(service, loadIncidents(at, service.id), at));
  });

  return app;
}
