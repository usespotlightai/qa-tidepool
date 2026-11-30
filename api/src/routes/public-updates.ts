import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { PUBLIC_UPDATE_STATUSES, addPublicUpdate, listPublicUpdates } from '../public-updates.js';

const updateSchema = z.strictObject({
  status: z.enum(PUBLIC_UPDATE_STATUSES),
  message: z.string().trim().min(1).max(280),
});

const idSchema = z.object({ id: z.coerce.number().int().positive() });

export function publicUpdatesRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const parsed = idSchema.safeParse(param);
    if (!parsed.success) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(parsed.data.id);
    return row ? parsed.data.id : undefined;
  };

  app.post('/:id/public-updates', async (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const raw: unknown = await c.req.json().catch(() => undefined);
    const parsed = updateSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'invalid request', issues: parsed.error.issues }, 400);
    }
    const row = addPublicUpdate(db, id, parsed.data.status, parsed.data.message, now());
    console.log(JSON.stringify({ event: 'public_update_created', incident_id: id, status: row.status }));
    return c.json(row, 201);
  });

  app.get('/:id/public-updates', (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    return c.json(listPublicUpdates(db, id));
  });

  return app;
}
