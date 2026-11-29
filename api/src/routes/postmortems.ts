import { Hono } from 'hono';
import { z } from 'zod';
import type { Db, IncidentRow, PostmortemRow } from '../db.js';
import { listActionItems } from './action-items.js';
import {
  draftTimeline,
  isEditable,
  missingRequired,
  TRANSITIONS,
  timelineEntrySchema,
  type TransitionAction,
} from '../domain/postmortem.js';
import { listEscalations } from '../escalations.js';
import { listTimeline } from '../timeline.js';

const idSchema = z.object({ id: z.coerce.number().int().positive() });

const patchSchema = z
  .strictObject({
    summary: z.string(),
    impact: z.string(),
    root_cause: z.string(),
    timeline: z.array(timelineEntrySchema),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });

const serialize = (row: PostmortemRow) => ({ ...row, timeline: JSON.parse(row.timeline) as unknown });

export function postmortemsRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const reject = (incidentId: number, reason: string) =>
    console.log(`postmortem.rejected incident_id=${incidentId} reason=${reason}`);

  const rejectMove = (postmortemId: number, action: string, reason: string) =>
    console.log(`postmortem.rejected postmortem_id=${postmortemId} action=${action} reason=${reason}`);

  const findPostmortem = (id: number) =>
    db.prepare('SELECT * FROM postmortems WHERE id = ?').get(id) as PostmortemRow | undefined;

  app.post('/incidents/:id/postmortem', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const incident = parsed.success
      ? (db.prepare('SELECT * FROM incidents WHERE id = ?').get(parsed.data.id) as IncidentRow | undefined)
      : undefined;
    if (!incident) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    if (incident.status !== 'resolved') {
      reject(incident.id, 'not_resolved');
      return c.json({ error: 'incident is not resolved' }, 409);
    }
    if (incident.severity !== 'SEV1' && incident.severity !== 'SEV2') {
      reject(incident.id, 'severity');
      return c.json({ error: 'postmortems are only for SEV1 and SEV2 incidents' }, 409);
    }
    const create = db.transaction((): PostmortemRow | undefined => {
      if (db.prepare('SELECT id FROM postmortems WHERE incident_id = ?').get(incident.id)) return undefined;
      const timeline = draftTimeline(incident, listTimeline(db, incident.id), listEscalations(db, incident.id));
      const at = now().toISOString();
      const info = db
        .prepare(
          'INSERT INTO postmortems (incident_id, timeline, created_at, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(incident.id, JSON.stringify(timeline), at, at);
      return findPostmortem(Number(info.lastInsertRowid));
    });
    let row: PostmortemRow | undefined;
    try {
      row = create();
    } catch (err) {
      if (!(err instanceof Error) || !/UNIQUE/.test(err.message)) throw err;
    }
    if (!row) {
      reject(incident.id, 'exists');
      return c.json({ error: 'postmortem already exists' }, 409);
    }
    const body = serialize(row);
    console.log(
      `postmortem.created incident_id=${incident.id} postmortem_id=${row.id} timeline_entries=${(body.timeline as unknown[]).length}`,
    );
    return c.json(body, 201);
  });

  app.get('/incidents/:id/postmortem', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const rawId = c.req.param('id');
    const incidentExists =
      parsed.success && db.prepare('SELECT id FROM incidents WHERE id = ?').get(parsed.data.id) !== undefined;
    if (!parsed.success || !incidentExists) return c.json({ error: `incident ${rawId} not found` }, 404);
    const row = db.prepare('SELECT * FROM postmortems WHERE incident_id = ?').get(parsed.data.id) as
      | PostmortemRow
      | undefined;
    if (!row) return c.json({ error: `postmortem for incident ${rawId} not found` }, 404);
    return c.json(serialize(row));
  });

  app.get('/postmortems/:id', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const row = parsed.success ? findPostmortem(parsed.data.id) : undefined;
    if (!row) return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    return c.json({ ...serialize(row), action_items: listActionItems(db, row.id) });
  });

  app.patch('/postmortems/:id', async (c) => {
    const parsedId = idSchema.safeParse(c.req.param());
    const row = parsedId.success ? findPostmortem(parsedId.data.id) : undefined;
    if (!row) return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    const editRejected = () => {
      console.log(`postmortem.edit_rejected postmortem_id=${row.id} reason=published`);
      return c.json({ error: 'postmortem is published' }, 409);
    };
    if (!isEditable(row)) return editRejected();
    const raw: unknown = await c.req.json().catch(() => undefined);
    const parsed = patchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'invalid request', issues: parsed.error.issues }, 400);
    }
    const v = parsed.data;
    // The row was read before awaiting the body; a publish may have landed since.
    const result = db
      .prepare(
        "UPDATE postmortems SET summary = ?, impact = ?, root_cause = ?, timeline = ?, updated_at = ? WHERE id = ? AND state != 'published'",
      )
      .run(
      v.summary ?? row.summary,
      v.impact ?? row.impact,
      v.root_cause ?? row.root_cause,
      v.timeline ? JSON.stringify(v.timeline) : row.timeline,
      now().toISOString(),
      row.id,
    );
    if (result.changes === 0) return editRejected();
    return c.json(serialize(findPostmortem(row.id) as PostmortemRow));
  });

  for (const action of Object.keys(TRANSITIONS) as TransitionAction[]) {
    const { from, to } = TRANSITIONS[action];
    app.post(`/postmortems/:id/${action}`, (c) => {
      const parsedId = idSchema.safeParse(c.req.param());
      const row = parsedId.success ? findPostmortem(parsedId.data.id) : undefined;
      if (!row) return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
      const illegal = () => {
        rejectMove(row.id, action, 'illegal_move');
        return c.json({ error: `cannot ${action} a postmortem that is ${row.state}` }, 409);
      };
      if (row.state !== from) return illegal();
      if (action !== 'return') {
        const missing = missingRequired(row);
        if (missing.length > 0) {
          rejectMove(row.id, action, 'missing_fields');
          return c.json({ error: `missing required fields: ${missing.join(', ')}`, missing }, 400);
        }
      }
      const at = now().toISOString();
      const info =
        to === 'published'
          ? db
              .prepare('UPDATE postmortems SET state = ?, updated_at = ?, published_at = ? WHERE id = ? AND state = ?')
              .run(to, at, at, row.id, from)
          : db
              .prepare('UPDATE postmortems SET state = ?, updated_at = ? WHERE id = ? AND state = ?')
              .run(to, at, row.id, from);
      if (info.changes === 0) return illegal();
      console.log(`postmortem.transition postmortem_id=${row.id} from=${from} to=${to}`);
      return c.json(serialize(findPostmortem(row.id) as PostmortemRow));
    });
  }

  return app;
}
