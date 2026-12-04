import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { PUBLIC_UPDATE_STATUSES, addPublicUpdate, listPublicUpdates } from '../public-updates.js';
import { parseId, parseJson } from '../validation.js';
import type { RegisterFn } from './deps.js';

const updateSchema = z.strictObject({
  status: z.enum(PUBLIC_UPDATE_STATUSES),
  message: z.string().trim().min(1).max(280),
});

export function publicUpdatesRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const id = parseId(param['id']);
    if (id === undefined) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(id);
    return row ? id : undefined;
  };

  app.post('/:id/public-updates', async (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const parsed = await parseJson(c, updateSchema);
    if (!parsed.ok) return parsed.response;
    const row = addPublicUpdate(db, id, parsed.data.status, parsed.data.message, now());
    console.log(JSON.stringify({ event: 'public_update_created', incident_id: id, status: row.status }));
    return c.json(row, 201);
  });

  app.get('/:id/public-updates', (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const rows = listPublicUpdates(db, id);
    c.header('X-Total-Count', String(rows.length));
    return c.json(rows);
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', publicUpdatesRoutes(d.db, d.now));
};
