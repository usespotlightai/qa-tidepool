import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import { loadResponseTimes, loadSloRows, loadVolume, parseRange, queryActionItems } from '../reports.js';

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  team: z.string().min(1).optional(),
});

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

export function reportsWeeklyRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', zValidator('query', querySchema, onInvalid), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const at = now();
    const range = parseRange(q, at, 7);
    if ('error' in range) return c.json({ error: range.error }, 400);
    const { from, to } = range;

    const rt = loadResponseTimes(db, at, range, { team: q.team });
    const { weeks } = loadVolume(db, range, { team: q.team });
    const slo = loadSloRows(db, at, q.team);
    const items = queryActionItems(db, at.toISOString().slice(0, 10), { status: 'open', team: q.team }).map(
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
      `reports.weekly from=${from} to=${to} team=${q.team ?? ''} services=${slo.length} open_items=${items.length} overdue_items=${overdueCount} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.json({
      from,
      to,
      team: q.team ?? null,
      response_times: rt.report,
      volume: { weeks },
      slo,
      action_items: { open_count: items.length, overdue_count: overdueCount, items },
    });
  });

  return app;
}
