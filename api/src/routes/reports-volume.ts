import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import { loadVolume, parseRange } from '../reports.js';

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

export function reportsVolumeRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', zValidator('query', querySchema, onInvalid), (c) => {
    const q = c.req.valid('query');
    const range = parseRange(q, now(), 30);
    if ('error' in range) return c.json({ error: range.error }, 400);
    const { from, to } = range;
    const { weeks, total } = loadVolume(db, range, { team: q.team, serviceId: q.service_id });
    console.log(
      `reports/volume from=${from} to=${to} team=${q.team ?? '-'} service_id=${q.service_id ?? '-'} weeks=${weeks.length} total=${total}`,
    );
    return c.json({ from, to, weeks });
  });

  return app;
}
