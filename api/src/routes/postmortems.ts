import { Hono } from 'hono';
import { z } from 'zod';
import type { Db, IncidentRow, PostmortemRow } from '../db.js';
import { limitQuerySchema, listActionItems } from './action-items.js';
import {
  draftTimeline,
  isEditable,
  missingRequired,
  SUMMARY_MAX,
  TRANSITIONS,
  timelineEntrySchema,
  type TransitionAction,
} from '../domain/postmortem.js';
import { timestamp } from '../domain/timestamp.js';
import { etagMatches, weakEtag } from '../etag.js';
import { corpSameOrigin, echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import { listEscalations } from '../escalations.js';
import { listTimeline } from '../timeline.js';
import { offsetQuerySchema, parseId, parseJson, rejectRepeatedQuery, requireJson, validateQuery } from '../validation.js';
import type { RegisterFn } from './deps.js';

const patchSchema = z
  .strictObject({
    summary: z.string().trim().min(1).max(SUMMARY_MAX, `summary must be at most ${SUMMARY_MAX} characters`),
    impact: z.string().max(SUMMARY_MAX, `impact must be at most ${SUMMARY_MAX} characters`),
    root_cause: z.string().max(SUMMARY_MAX, `root_cause must be at most ${SUMMARY_MAX} characters`),
    timeline: z.array(timelineEntrySchema),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });

const listQuerySchema = z.object({
  state: z.enum(['draft', 'in_review', 'published']).optional(),
  service_id: z.coerce.number().int().positive().optional(),
  incident_id: z.coerce.number().int().positive().optional(),
  team: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  since: timestamp('since').optional(),
  ...limitQuerySchema.shape,
  offset: offsetQuerySchema.optional(),
}).strict();

export const serializePostmortem = (row: PostmortemRow) => ({ ...row, timeline: JSON.parse(row.timeline) as unknown });

export function postmortemsRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const reject = (incidentId: number, reason: string) =>
    console.log(`postmortem.rejected incident_id=${incidentId} reason=${reason}`);

  const rejectMove = (postmortemId: number, action: string, reason: string) =>
    console.log(`postmortem.rejected postmortem_id=${postmortemId} action=${action} reason=${reason}`);

  const findPostmortem = (id: number) =>
    db.prepare('SELECT * FROM postmortems WHERE id = ?').get(id) as PostmortemRow | undefined;

  app.post('/incidents/:id/postmortem', (c) => {
    const incidentIdParam = parseId(c.req.param('id'));
    const incident = incidentIdParam !== undefined
      ? (db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentIdParam) as IncidentRow | undefined)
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
    const body = serializePostmortem(row);
    console.log(
      `postmortem.created incident_id=${incident.id} postmortem_id=${row.id} timeline_entries=${(body.timeline as unknown[]).length}`,
    );
    c.header('Location', `/postmortems/${row.id}`);
    return c.json(body, 201);
  });

  app.get('/incidents/:id/postmortem', noStore, noSniff, (c) => {
    const parsedId = parseId(c.req.param('id'));
    const rawId = c.req.param('id');
    const incidentExists =
      parsedId !== undefined && db.prepare('SELECT id FROM incidents WHERE id = ?').get(parsedId) !== undefined;
    if (parsedId === undefined || !incidentExists) return c.json({ error: `incident ${rawId} not found` }, 404);
    const row = db.prepare('SELECT * FROM postmortems WHERE incident_id = ?').get(parsedId) as
      | PostmortemRow
      | undefined;
    if (!row) return c.json({ error: `postmortem for incident ${rawId} not found` }, 404);
    return c.json({ ...serializePostmortem(row), action_items: listActionItems(db, row.id) });
  });

  app.get('/postmortems', noStore, noSniff, corpSameOrigin, referrerPolicy, echoRequestId, varyAcceptEncoding, frameDeny, rejectRepeatedQuery('postmortems.list_rejected'), validateQuery(listQuerySchema), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (q.state !== undefined) {
      where.push('pm.state = ?');
      params.push(q.state);
    }
    if (q.service_id !== undefined) {
      where.push('i.service_id = ?');
      params.push(q.service_id);
    }
    if (q.team !== undefined) {
      where.push('i.service_id IN (SELECT id FROM services WHERE owner_team = ?)');
      params.push(q.team);
    }
    if (q.incident_id !== undefined) {
      where.push('pm.incident_id = ?');
      params.push(q.incident_id);
    }
    if (q.q !== undefined) {
      where.push('instr(LOWER(pm.summary), LOWER(?)) > 0');
      params.push(q.q);
    }
    const sinceIso = q.since === undefined ? undefined : new Date(q.since).toISOString();
    if (sinceIso !== undefined) {
      where.push('pm.created_at >= ?');
      params.push(sinceIso);
    }
    const from = `FROM postmortems pm JOIN incidents i ON i.id = pm.incident_id${
      where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
    }`;
    const filterParams = [...params];
    const offset = q.offset ?? 0;
    if (q.limit !== undefined) params.push(q.limit);
    else if (offset > 0) params.push(-1);
    if (offset > 0) params.push(offset);
    const dir = q.order === 'asc' ? 'ASC' : 'DESC';
    const rows = db
      .prepare(
        `SELECT pm.* ${from} ORDER BY pm.created_at ${dir}, pm.id ${dir}${
          q.limit === undefined && offset === 0 ? '' : offset > 0 ? ' LIMIT ? OFFSET ?' : ' LIMIT ?'
        }`,
      )
      .all(...params) as PostmortemRow[];
    const total =
      q.limit === undefined && offset === 0
        ? rows.length
        : (db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...filterParams) as { n: number }).n;
    const body = JSON.stringify(rows.map(serializePostmortem));
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`postmortems.not_modified count=${rows.length} total=${total} state=${q.state ?? '-'} service_id=${q.service_id ?? '-'} team=${q.team ?? '-'} incident_id=${q.incident_id ?? '-'} q=${q.q === undefined ? '-' : q.q.length} limit=${q.limit ?? '-'} offset=${q.offset ?? '-'} order=${q.order ?? '-'} since=${sinceIso ?? '-'} ms=${Math.round(performance.now() - startedAt)}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    console.log(`postmortems.listed count=${rows.length} total=${total} state=${q.state ?? '-'} service_id=${q.service_id ?? '-'} team=${q.team ?? '-'} incident_id=${q.incident_id ?? '-'} q=${q.q === undefined ? '-' : q.q.length} limit=${q.limit ?? '-'} offset=${q.offset ?? '-'} order=${q.order ?? '-'} since=${sinceIso ?? '-'} ms=${Math.round(performance.now() - startedAt)}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
  });

  app.get('/postmortems/:id', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : findPostmortem(id);
    if (!row) return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    const actionItems = listActionItems(db, row.id);
    const openActionItems = actionItems.filter((i) => i.status === 'open').length;
    const body = JSON.stringify({ ...serializePostmortem(row), action_items: actionItems, open_action_items: openActionItems });
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`postmortem.not_modified id=${row.id}`);
      return c.body(null, 304, { ETag: etag });
    }
    console.log(`postmortem.fetched id=${row.id} action_items=${actionItems.length}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag });
  });

  app.patch('/postmortems/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : findPostmortem(id);
    if (!row) return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const editRejected = () => {
      console.log(`postmortem.edit_rejected postmortem_id=${row.id} reason=published`);
      return c.json({ error: 'postmortem is published' }, 409);
    };
    if (!isEditable(row)) return editRejected();
    const parsed = await parseJson(c, patchSchema);
    if (!parsed.ok) {
      const { issues } = (await parsed.response.clone().json().catch(() => ({}))) as { issues?: { path?: unknown[]; message?: string }[] };
      for (const issue of issues ?? []) {
        const field = issue.path?.[0];
        if ((field === 'summary' || field === 'impact' || field === 'root_cause') && issue.message?.includes('at most')) {
          console.log(`postmortem.rejected postmortem_id=${row.id} action=patch reason=too_long field=${field}`);
        }
      }
      return parsed.response;
    }
    const v = parsed.data;
    // Compute which fields changed before the UPDATE
    const fieldsChanged: string[] = [];
    if (v.summary !== undefined && v.summary !== row.summary) fieldsChanged.push('summary');
    if (v.impact !== undefined && v.impact !== row.impact) fieldsChanged.push('impact');
    if (v.root_cause !== undefined && v.root_cause !== row.root_cause) fieldsChanged.push('root_cause');
    if (v.timeline !== undefined && JSON.stringify(v.timeline) !== row.timeline) fieldsChanged.push('timeline');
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
    console.log(`postmortem.edited postmortem_id=${row.id} fields=${fieldsChanged.join(',') || '-'}`);
    return c.json(serializePostmortem(findPostmortem(row.id) as PostmortemRow));
  });

  for (const action of Object.keys(TRANSITIONS) as TransitionAction[]) {
    const { from, to } = TRANSITIONS[action];
    app.post(`/postmortems/:id/${action}`, (c) => {
      const id = parseId(c.req.param('id'));
      const row = id === undefined ? undefined : findPostmortem(id);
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
      return c.json(serializePostmortem(findPostmortem(row.id) as PostmortemRow));
    });
  }

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/', postmortemsRoutes(d.db, d.now));
};
