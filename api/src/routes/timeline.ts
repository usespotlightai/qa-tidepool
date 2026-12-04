import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { addTimelineEntry, listTimeline } from '../timeline.js';
import { invalidRequest, parseId, parseJson, requireJson } from '../validation.js';
import type { RegisterFn } from './deps.js';

const noteSchema = z.strictObject({
  body: z.string().trim().min(1),
  author: z.string().trim().min(1).optional(),
});

// The list takes no query parameters; add a known one here. Strict, so any key is rejected and named.
const listQuerySchema = z.strictObject({});

export function timelineRoutes(db: Db): Hono {
  const app = new Hono();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const id = parseId(param['id']);
    if (id === undefined) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(id);
    return row ? id : undefined;
  };

  app.post('/:id/timeline', async (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const parsed = await parseJson(c, noteSchema);
    if (!parsed.ok) return parsed.response;
    return c.json(addTimelineEntry(db, id, 'note', parsed.data.body, parsed.data.author), 201);
  });

  app.get('/:id/timeline', (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    // 404 wins over a bad query, so the query is checked here, not by validator middleware.
    const keys = Object.fromEntries(Object.keys(c.req.queries()).map((k) => [k, true]));
    const parsed = listQuerySchema.safeParse(keys);
    if (!parsed.success) {
      console.log(`incident.timeline_rejected incident_id=${id} reason=unknown_query_param`);
      return invalidRequest(c, parsed.error.issues);
    }
    return c.json(listTimeline(db, id));
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', timelineRoutes(d.db));
};
