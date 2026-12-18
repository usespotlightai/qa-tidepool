import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { ActionItemRow, Db } from '../db.js';
import { isOverdue } from '../domain/action-items.js';
import { isValidIsoDate } from '../domain/oncall.js';
import { timestamp } from '../domain/timestamp.js';
import { queryActionItems, queryActionItemSummary, toByOwner } from '../reports.js';
import { corpSameOrigin, echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import { etagMatches, weakEtag } from '../etag.js';
import { TITLE_LIMIT } from './incidents.js';
import { offsetQuerySchema, onInvalid, parseId, parseJson, rejectRepeatedQuery, requireJson, validateQuery } from '../validation.js';
import type { RegisterFn } from './deps.js';

const fields = {
  title: z.string().trim().min(1).max(TITLE_LIMIT),
  owner_email: z.string().trim().max(254).email(),
  due_date: z.string().refine(isValidIsoDate, { message: 'due_date must be a valid YYYY-MM-DD date' }),
};

const createSchema = z.strictObject(fields);

const patchSchema = z
  .strictObject({ ...fields, status: z.enum(['open', 'done']) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });

const LIMIT_MESSAGE = 'limit must be between 1 and 100';
export const limitQuerySchema = z.object({
  limit: z.coerce.number({ message: LIMIT_MESSAGE }).int(LIMIT_MESSAGE).min(1, LIMIT_MESSAGE).max(100, LIMIT_MESSAGE).optional(),
});

const listQuerySchema = z.object({
  overdue: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  status: z.enum(['open', 'done']).optional(),
  owner: z.string().trim().min(1).optional(),
  service_id: z.coerce.number().int().positive().optional(),
  team: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).max(TITLE_LIMIT).optional(),
  incident_id: z.coerce.number().int().positive().optional(),
  ...limitQuerySchema.shape,
  offset: offsetQuerySchema.optional(),
  since: timestamp('since').optional(),
  due_before: z.string().refine(isValidIsoDate, { message: 'due_before must be a valid YYYY-MM-DD date' }).optional(),
  order: z.enum(['asc', 'desc']).optional(),
}).strict();

const summaryQuerySchema = z.strictObject({ by: z.enum(['owner']).optional(), service_id: z.coerce.number().int().positive().optional(), team: z.string().trim().min(1).optional() });

/** Logs each unknown query parameter, then answers with the uniform 400. */
const validateSummaryQuery = zValidator('query', summaryQuerySchema, (result, c) => {
  if (!result.success) {
    for (const issue of result.error.issues) {
      if (issue.code !== 'unrecognized_keys') continue;
      for (const key of issue.keys) {
        console.info(`action_items.summary_rejected reason=unknown_query_param param=${JSON.stringify(key)}`);
      }
    }
  }
  return onInvalid?.(result, c);
});

// Inclusive, ISO-8601 with an offset (encode `+` as %2B in a query string).
const postmortemItemsQuerySchema = z
  .object({ since: timestamp('since').optional(), order: z.enum(['asc', 'desc']).optional(), status: z.enum(['open', 'done']).optional(), ...limitQuerySchema.shape, offset: offsetQuerySchema.optional() })
  .strict();

/** `sinceIso` must be UTC `toISOString()` form, like the stored `created_at`, so the string comparison is chronological. */
const ORDER_BY = {
  default: 'due_date, id',
  asc: 'created_at ASC, id ASC',
  desc: 'created_at DESC, id DESC',
} as const;

export const listActionItems = (
  db: Db,
  postmortemId: number,
  sinceIso?: string,
  limit?: number,
  order?: 'asc' | 'desc',
  status?: 'open' | 'done',
): ActionItemRow[] => {
  const params: (number | string)[] = [postmortemId];
  if (sinceIso !== undefined) params.push(sinceIso);
  if (status !== undefined) params.push(status);
  if (limit !== undefined) params.push(limit);
  return db
    .prepare(
      `SELECT * FROM action_items WHERE postmortem_id = ?${sinceIso === undefined ? '' : ' AND created_at >= ?'}${status === undefined ? '' : ' AND status = ?'} ORDER BY ${ORDER_BY[order ?? 'default']}${limit === undefined ? '' : ' LIMIT ?'}`,
    )
    .all(...params) as ActionItemRow[];
};

export function actionItemsRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const postmortemExists = (id: number) => db.prepare('SELECT id FROM postmortems WHERE id = ?').get(id) !== undefined;
  const findItem = (id: number) =>
    db.prepare('SELECT * FROM action_items WHERE id = ?').get(id) as ActionItemRow | undefined;

  app.get('/action-items', noStore, noSniff, corpSameOrigin, referrerPolicy, frameDeny, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('action_items.list_rejected'), validateQuery(listQuerySchema), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const today = now().toISOString().slice(0, 10);
    const sinceIso = q.since === undefined ? undefined : new Date(q.since).toISOString();
    const result = queryActionItems(db, today, {
      overdue: q.overdue,
      status: q.status,
      owner: q.owner,
      serviceId: q.service_id,
      team: q.team,
      q: q.q,
      incidentId: q.incident_id,
      since: sinceIso,
      dueBefore: q.due_before,
      order: q.order,
    });
    const total = result.length;
    // After the overdue=false filter (done in memory), so the limit never under-returns; X-Total-Count stays pre-offset and pre-limit; offset is applied before limit.
    const offset = q.offset ?? 0;
    const items = q.limit === undefined && offset === 0 ? result : result.slice(offset, q.limit === undefined ? undefined : offset + q.limit);
    const body = JSON.stringify(items);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`action_items.not_modified count=${items.length} total=${total}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    console.log(
      `action_items.listed count=${items.length} total=${total} overdue=${q.overdue ?? '-'} status=${q.status ?? '-'} service_id=${q.service_id ?? '-'} team=${q.team ?? '-'} q=${JSON.stringify(q.q ?? '-')} incident_id=${q.incident_id ?? '-'} limit=${q.limit ?? '-'} offset=${q.offset ?? '-'} since=${sinceIso ?? '-'} due_before=${q.due_before ?? '-'} order=${q.order ?? '-'} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
  });

  app.get('/action-items/summary', noStore, noSniff, corpSameOrigin, rejectRepeatedQuery('action_items.summary_rejected'), validateSummaryQuery, (c) => {
    const q = c.req.valid('query');
    const today = now().toISOString().slice(0, 10);
    const result = queryActionItemSummary(db, today, q.service_id, q.team);
    console.log(
      `action_items.summary owners=${result.length} overdue_total=${result.reduce((n, r) => n + r.overdue, 0)}${q.by ? ` by=${q.by}` : ''} service_id=${q.service_id ?? '-'} team=${q.team ?? '-'}`,
    );
    if (q.by === 'owner') return c.json({ summary: result, byOwner: toByOwner(result) });
    return c.json(result);
  });

  app.get('/action-items/:id', noStore, noSniff, (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : findItem(id);
    if (!row) return c.json({ error: `action item ${c.req.param('id')} not found` }, 404);
    const today = now().toISOString().slice(0, 10);
    const overdue = isOverdue(row, today);
    const body = JSON.stringify({ ...row, overdue });
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`action_item.not_modified postmortem_id=${row.postmortem_id} action_item_id=${row.id} overdue=${overdue}`);
      return c.body(null, 304, { ETag: etag });
    }
    console.log(`action_item.fetched postmortem_id=${row.postmortem_id} action_item_id=${row.id} overdue=${overdue}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag });
  });

  app.post('/postmortems/:id/action-items', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === undefined || !postmortemExists(id)) {
      return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    }
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const parsed = await parseJson(c, createSchema);
    if (!parsed.ok) return parsed.response;
    const v = parsed.data;
    const at = now().toISOString();
    const info = db
      .prepare(
        'INSERT INTO action_items (postmortem_id, title, owner_email, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, v.title, v.owner_email, v.due_date, at, at);
    const row = findItem(Number(info.lastInsertRowid)) as ActionItemRow;
    console.log(`action_item.created postmortem_id=${row.postmortem_id} action_item_id=${row.id}`);
    c.header('Location', `/action-items/${row.id}`);
    return c.json(row, 201);
  });

  app.get('/postmortems/:id/action-items', noStore, noSniff, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('postmortem_action_items.list_rejected'), validateQuery(postmortemItemsQuerySchema), (c) => {
    const id = parseId(c.req.param('id'));
    if (id === undefined || !postmortemExists(id)) {
      return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    }
    const { since, limit, order, offset, status } = c.req.valid('query');
    const sinceIso = since === undefined ? undefined : new Date(since).toISOString();
    const all = listActionItems(db, id, sinceIso, undefined, order, status);
    const total = all.length;
    const start = offset ?? 0;
    const result = all.slice(start, limit === undefined ? undefined : start + limit);
    const body = JSON.stringify(result);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`postmortem_action_items.not_modified postmortem_id=${id} count=${result.length}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    console.log(`postmortem_action_items.listed postmortem_id=${id} since=${sinceIso ?? '-'} order=${order ?? '-'} status=${status ?? '-'} offset=${offset ?? '-'} count=${result.length} total=${total}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
  });

  app.patch('/action-items/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : findItem(id);
    if (!row) return c.json({ error: `action item ${c.req.param('id')} not found` }, 404);
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const parsed = await parseJson(c, patchSchema);
    if (!parsed.ok) return parsed.response;
    const v = parsed.data;
    const at = now().toISOString();
    const status = v.status ?? row.status;
    const completedAt = status === 'open' ? null : row.status === 'done' ? row.completed_at : at;
    db.prepare(
      'UPDATE action_items SET title = ?, owner_email = ?, due_date = ?, status = ?, completed_at = ?, updated_at = ? WHERE id = ?',
    ).run(
      v.title ?? row.title,
      v.owner_email ?? row.owner_email,
      v.due_date ?? row.due_date,
      status,
      completedAt,
      at,
      row.id,
    );
    console.log(
      `action_item.updated postmortem_id=${row.postmortem_id} action_item_id=${row.id} status=${status}`,
    );
    return c.json(findItem(row.id) as ActionItemRow);
  });

  app.delete('/action-items/:id', (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : findItem(id);
    if (!row) return c.json({ error: `action item ${c.req.param('id')} not found` }, 404);
    db.prepare('DELETE FROM action_items WHERE id = ?').run(row.id);
    console.log(`action_item.deleted postmortem_id=${row.postmortem_id} action_item_id=${row.id}`);
    return c.body(null, 204);
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/', actionItemsRoutes(d.db, d.now));
};
