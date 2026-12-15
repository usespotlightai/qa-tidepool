import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { loadVolume, parseRange } from '../reports.js';
import { noStore } from '../http.js';
import { invalidRequest, validateQuery } from '../validation.js';
import type { RegisterFn } from './deps.js';

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  team: z.string().min(1).optional(),
  include_loadtest: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  service_id: z.coerce.number().int().positive().optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
});

export function reportsVolumeRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', noStore, validateQuery(querySchema), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const includeLoadtest = q.include_loadtest === true;
    const range = parseRange(q, now(), q.days ?? 30);
    if ('issues' in range) return invalidRequest(c, range.issues);
    const { from, to } = range;
    const { weeks, total } = loadVolume(db, range, { team: q.team, serviceId: q.service_id, includeLoadtest });
    console.log(
      `reports/volume from=${from} to=${to} team=${q.team ?? '-'} service_id=${q.service_id ?? '-'} days=${q.days ?? '-'} include_loadtest=${includeLoadtest} weeks=${weeks.length} total=${total} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.json({ from, to, weeks });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/reports/volume', reportsVolumeRoutes(d.db, d.now));
};
