import { Hono } from 'hono';
import { z } from 'zod';
import { isoWeekRange } from '../domain/iso-week.js';
import type { Db } from '../db.js';
import { loadResponseTimes, loadSloRows, loadVolume, parseRange, queryActionItems } from '../reports.js';
import { noStore } from '../http.js';
import { invalidRequest, validateQuery } from '../validation.js';
import type { RegisterFn } from './deps.js';

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  week: z.string().optional(),
  team: z.string().min(1).optional(),
  service_id: z.coerce.number().int().positive().optional(),
  include_loadtest: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export function reportsWeeklyRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', noStore, validateQuery(querySchema), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const includeLoadtest = q.include_loadtest === true;
    const at = now();
    let range: ReturnType<typeof parseRange>;
    if (q.week !== undefined) {
      const w = isoWeekRange(q.week);
      if (q.from !== undefined || q.to !== undefined) {
        return invalidRequest(c, [{ code: 'custom', path: ['week'], message: 'week cannot be combined with from or to' }]);
      }
      if (w === null) {
        return invalidRequest(c, [{ code: 'custom', path: ['week'], message: 'week must be an ISO week like 2026-W49' }]);
      }
      range = {
        ...w,
        from: new Date(w.fromMs).toISOString(),
        to: new Date(w.toMs).toISOString(),
      };
    } else {
      range = parseRange(q, at, 7);
    }
    if ('issues' in range) return invalidRequest(c, range.issues);
    const { from, to } = range;
    if (q.service_id !== undefined && db.prepare('SELECT 1 FROM services WHERE id = ?').get(q.service_id) === undefined) {
      console.log(`reports.weekly_rejected reason=unknown_service service_id=${q.service_id}`);
      return c.json({ error: `service ${q.service_id} not found` }, 404);
    }

    const rt = loadResponseTimes(db, at, range, { team: q.team, serviceId: q.service_id, includeLoadtest });
    const { weeks } = loadVolume(db, range, { team: q.team, serviceId: q.service_id, includeLoadtest });
    const slo = loadSloRows(db, at, q.team, includeLoadtest, q.service_id);
    const items = queryActionItems(db, at.toISOString().slice(0, 10), {
      status: 'open',
      team: q.team,
      serviceId: q.service_id,
      includeLoadtest,
    }).map(
      (r) => ({
        id: r.id,
        title: r.title,
        owner_email: r.owner_email,
        due_date: r.due_date,
        overdue: r.overdue,
        incident_id: r.incident_id,
        service_id: r.service_id,
        service_name: r.service_name,
      }),
    );
    const overdueCount = items.filter((i) => i.overdue).length;
    console.log(
      `reports.weekly from=${from} to=${to} week=${q.week ?? ''} team=${q.team ?? ''} service_id=${q.service_id ?? ''} include_loadtest=${includeLoadtest} services=${slo.length} open_items=${items.length} overdue_items=${overdueCount} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.json({
      from,
      to,
      team: q.team ?? null,
      service_id: q.service_id ?? null,
      response_times: rt.report,
      volume: { weeks },
      slo,
      action_items: { open_count: items.length, overdue_count: overdueCount, items },
    });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/reports/weekly', reportsWeeklyRoutes(d.db, d.now));
};
