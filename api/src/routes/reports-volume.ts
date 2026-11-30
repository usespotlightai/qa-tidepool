import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import { computeWeeklyVolume, type VolumeIncident } from '../domain/volume.js';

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

export function reportsVolumeRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/', zValidator('query', querySchema, onInvalid), (c) => {
    const q = c.req.valid('query');
    const toMs = q.to === undefined ? now().getTime() : Date.parse(q.to);
    const fromMs = q.from === undefined ? toMs - 30 * DAY_MS : Date.parse(q.from);
    if (fromMs > toMs) return c.json({ error: 'from must not be after to' }, 400);
    // Stored created_at is toISOString() (UTC, Z, ms), so compare normalised strings.
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();

    const params: Array<string | number> = [from, to];
    let filters = '';
    if (q.team !== undefined) {
      filters += ' AND s.owner_team = ?';
      params.push(q.team);
    }
    if (q.service_id !== undefined) {
      filters += ' AND i.service_id = ?';
      params.push(q.service_id);
    }
    const incidents = db
      .prepare(
        `SELECT i.created_at, i.severity FROM incidents i
         JOIN services s ON s.id = i.service_id
         WHERE i.created_at >= ? AND i.created_at <= ?${filters}`,
      )
      .all(...params) as VolumeIncident[];

    const weeks = computeWeeklyVolume(incidents, fromMs, toMs);
    console.log(
      `reports/volume from=${from} to=${to} team=${q.team ?? '-'} service_id=${q.service_id ?? '-'} weeks=${weeks.length} total=${incidents.length}`,
    );
    return c.json({ from, to, weeks });
  });

  return app;
}
