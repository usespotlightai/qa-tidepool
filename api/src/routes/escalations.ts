import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { listEscalations } from '../escalations.js';

const idSchema = z.object({ id: z.coerce.number().int().positive() });

export function escalationsRoutes(db: Db): Hono {
  const app = new Hono();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const parsed = idSchema.safeParse(param);
    if (!parsed.success) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(parsed.data.id);
    return row ? parsed.data.id : undefined;
  };

  app.get('/:id/escalations', (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    return c.json(listEscalations(db, id));
  });

  return app;
}
