import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { addTimelineEntry, listTimeline } from '../timeline.js';

const noteSchema = z.strictObject({
  body: z.string().trim().min(1),
  author: z.string().trim().min(1).optional(),
});

const idSchema = z.object({ id: z.coerce.number().int().positive() });

export function timelineRoutes(db: Db): Hono {
  const app = new Hono();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const parsed = idSchema.safeParse(param);
    if (!parsed.success) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(parsed.data.id);
    return row ? parsed.data.id : undefined;
  };

  app.post('/:id/timeline', async (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const raw: unknown = await c.req.json().catch(() => undefined);
    const parsed = noteSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'invalid request', issues: parsed.error.issues }, 400);
    }
    return c.json(addTimelineEntry(db, id, 'note', parsed.data.body, parsed.data.author), 201);
  });

  app.get('/:id/timeline', (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    return c.json(listTimeline(db, id));
  });

  return app;
}
