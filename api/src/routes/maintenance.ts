import { Hono } from 'hono';
import { etag, RETAINED_304_HEADERS } from 'hono/etag';
import { z } from 'zod';
import { etagMatches, weakEtag } from '../etag.js';
import { corpSameOrigin, echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import { invalidRequest, parseId, parseJson, rejectRepeatedQuery, requireJson, validateQuery } from '../validation.js';
import type { Db, MaintenanceRow } from '../db.js';
import { maintenanceState, windowsOverlap, type MaintenanceState } from '../domain/maintenance.js';
import type { RegisterFn } from './deps.js';

const COLUMNS =
  'id, service_id, title, description, starts_at, ends_at, canceled_at, created_at, updated_at';
const MAX_MS = 7 * 24 * 3_600_000;
const START_GRACE_MS = 60_000;
const STATES = ['scheduled', 'active', 'completed', 'canceled'] as const;

const iso = z.string().datetime();
const createTitle = z.string().trim().min(1).max(120);
const description = z.string().max(2000);

const createSchema = z.object({
  title: createTitle,
  description: description.default(''),
  starts_at: iso,
  ends_at: iso,
});

const patchSchema = z
  .object({ title: createTitle, description, starts_at: iso, ends_at: iso })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field required' });

const isoOffset = z.string().datetime({ offset: true });
const overlapsQuery = z
  .object({ from: isoOffset, to: isoOffset, service_id: z.coerce.number().int().positive().optional() })
  .refine((v) => Date.parse(v.to) > Date.parse(v.from), { path: ['to'], message: 'to must be after from' });
const LIMIT_MSG = 'limit must be an integer between 1 and 100';
const limitField = z.coerce
  .number({ message: LIMIT_MSG })
  .int(LIMIT_MSG)
  .min(1, LIMIT_MSG)
  .max(100, LIMIT_MSG)
  .optional();
const OFFSET_MSG = 'offset must be an integer between 0 and 10000';
const offsetField = z.coerce
  .number({ message: OFFSET_MSG })
  .int(OFFSET_MSG)
  .min(0, OFFSET_MSG)
  .max(10000, OFFSET_MSG)
  .optional();
const listQuery = z.strictObject({
  state: z.enum(STATES).optional(),
  limit: limitField,
  offset: offsetField,
  since: isoOffset.optional(),
  order: z.enum(['asc', 'desc']).optional(),
});
const allQuery = z.strictObject({
  state: z.enum(STATES).optional(),
  service_id: z.coerce.number().int().positive().optional(),
  limit: limitField,
  offset: offsetField,
  since: isoOffset.optional(),
  order: z.enum(['asc', 'desc']).optional(),
  q: z.string().trim().min(1).max(120).optional(),
});

const canon = (s: string): string => new Date(s).toISOString();

/**
 * Windows overlapping `[from, to)` (`ends_at > from AND starts_at < to`), canceled ones included so
 * callers can apply the canceled rules (see `mergedIntervals`). Ordered by `starts_at, id`.
 * `orderByCreated` orders by `created_at, id` in that direction instead. Every filter is optional. `excludeCanceled` drops canceled windows (default: included).
 */
export function loadMaintenanceWindows(
  db: Db,
  opts: { serviceId?: number; from?: Date; to?: Date; createdSince?: Date; excludeCanceled?: boolean; orderByCreated?: 'asc' | 'desc'; titleContains?: string } = {},
): MaintenanceRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (opts.serviceId !== undefined) {
    where.push('service_id = ?');
    args.push(opts.serviceId);
  }
  if (opts.from) {
    where.push('ends_at > ?');
    args.push(opts.from.toISOString());
  }
  if (opts.to) {
    where.push('starts_at < ?');
    args.push(opts.to.toISOString());
  }
  if (opts.createdSince) {
    where.push('created_at >= ?');
    args.push(opts.createdSince.toISOString());
  }
  if (opts.excludeCanceled) where.push('canceled_at IS NULL');
  if (opts.titleContains !== undefined) {
    where.push('instr(LOWER(title), LOWER(?)) > 0');
    args.push(opts.titleContains);
  }
  const dir = opts.orderByCreated === 'asc' ? 'ASC' : 'DESC';
  const orderBy = opts.orderByCreated ? `created_at ${dir}, id ${dir}` : 'starts_at, id';
  const sql = `SELECT ${COLUMNS} FROM maintenance_windows${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${orderBy}`;
  return db.prepare(sql).all(...args) as MaintenanceRow[];
}

export function maintenanceRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const toApi = (r: MaintenanceRow, at: Date) => ({ ...r, state: maintenanceState(r, at) });
  const find = (id: number): MaintenanceRow | undefined =>
    db.prepare(`SELECT ${COLUMNS} FROM maintenance_windows WHERE id = ?`).get(id) as
      | MaintenanceRow
      | undefined;
  const serviceExists = (id: number): boolean =>
    db.prepare('SELECT 1 FROM services WHERE id = ?').get(id) !== undefined;
  const serviceArchived = (id: number): boolean =>
    (db.prepare('SELECT archived_at FROM services WHERE id = ?').get(id) as { archived_at: string | null })
      .archived_at !== null;
  const log = (event: string, row: MaintenanceRow, extra: object = {}) =>
    console.log(JSON.stringify({ event, id: row.id, service_id: row.service_id, ...extra }));

  const invalid = (message: string, path: string) => ({
    issues: [{ code: 'custom', path: [path], message }],
  });

  // Rules shared by create and edit. Returns an error body or the overlapping window id.
  const checkTimes = (start: string, end: string) => {
    const s = Date.parse(start);
    const e = Date.parse(end);
    if (e <= s) return invalid('ends_at must be after starts_at', 'ends_at');
    if (e - s > MAX_MS) return invalid('window may not be longer than 7 days', 'ends_at');
    return undefined;
  };
  const overlapping = (serviceId: number, start: string, end: string, exceptId?: number) =>
    loadMaintenanceWindows(db, { serviceId }).find(
      (w) => w.id !== exceptId && w.canceled_at === null && windowsOverlap(w, { starts_at: start, ends_at: end }),
    );

  const overlapRejected = (
    op: 'create' | 'edit',
    serviceId: number,
    clash: { id: number; starts_at: string; ends_at: string },
  ) => {
    console.log(
      JSON.stringify({ event: 'maintenance.overlap_rejected', op, service_id: serviceId, conflicting_window_id: clash.id }),
    );
    return {
      error: `maintenance window overlaps window ${clash.id}`,
      conflicting_window_id: clash.id,
      conflicting_starts_at: clash.starts_at,
      conflicting_ends_at: clash.ends_at,
    };
  };

  const listFor = (
    serviceId: number | undefined,
    state: MaintenanceState | undefined,
    at: Date,
    createdSince?: Date,
    orderByCreated?: 'asc' | 'desc',
    titleContains?: string,
  ) =>
    loadMaintenanceWindows(db, { serviceId, createdSince, orderByCreated, titleContains })
      .map((r) => toApi(r, at))
      .filter((r) => !state || r.state === state);

  // A non-numeric id never matches, so it is a plain 404.
  const serviceId = (raw: string): number | undefined => {
    const id = parseId(raw);
    return id !== undefined && serviceExists(id) ? id : undefined;
  };

  app.post('/services/:id/maintenance', async (c) => {
    const sid = serviceId(c.req.param('id'));
    if (sid === undefined) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    if (serviceArchived(sid)) {
      console.info(`maintenance.create refused service=${sid} reason=archived`);
      return c.json({ error: `service ${sid} is archived` }, 409);
    }
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const parsed = await parseJson(c, createSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;
    const at = now();
    const starts_at = canon(body.starts_at);
    const ends_at = canon(body.ends_at);
    const bad = checkTimes(starts_at, ends_at);
    if (bad) {
      const duration = Date.parse(ends_at) - Date.parse(starts_at);
      if (duration > MAX_MS) {
        console.log(JSON.stringify({ event: 'maintenance.duration_rejected', service_id: sid, duration_ms: duration }));
      }
      return invalidRequest(c, bad.issues);
    }
    const startOffset = at.getTime() - Date.parse(starts_at);
    if (startOffset > START_GRACE_MS) {
      console.log(
        JSON.stringify({ event: 'maintenance.start_rejected', service_id: sid, start_offset_ms: startOffset }),
      );
      return invalidRequest(c, invalid('starts_at must not be in the past', 'starts_at').issues);
    }
    const clash = overlapping(sid, starts_at, ends_at);
    if (clash) return c.json(overlapRejected('create', sid, clash), 409);
    const ts = at.toISOString();
    const info = db
      .prepare(
        'INSERT INTO maintenance_windows (service_id, title, description, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(sid, body.title, body.description, starts_at, ends_at, ts, ts);
    const row = find(Number(info.lastInsertRowid)) as MaintenanceRow;
    log('maintenance.created', row, startOffset > 0 ? { start_offset_ms: startOffset } : {});
    c.header('Location', `/maintenance/${row.id}`);
    return c.json(toApi(row, at), 201);
  });

  app.get('/services/:id/maintenance', noStore, noSniff, varyAcceptEncoding, frameDeny, referrerPolicy, corpSameOrigin, echoRequestId, rejectRepeatedQuery('maintenance.service_list_rejected'), validateQuery(listQuery), (c) => {
    const startedAt = performance.now();
    const sid = serviceId(c.req.param('id'));
    if (sid === undefined) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const { state, limit, offset, since, order } = c.req.valid('query');
    const rows = listFor(sid, state, now(), since === undefined ? undefined : new Date(since), order);
    const total = String(rows.length);
    const skipped = offset ? rows.slice(offset) : rows;
    const capped = limit === undefined ? skipped : skipped.slice(0, limit);
    console.log(
      `maintenance.service_list service_id=${sid} since=${since === undefined ? '-' : canon(since)} limit=${limit ?? '-'} offset=${offset ?? '-'} state=${state ?? '-'} order=${order ?? '-'} count=${capped.length} total=${rows.length} ms=${Math.round(performance.now() - startedAt)}`,
    );
    const body = JSON.stringify(capped);
    const tag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), tag)) {
      console.log(`maintenance.service_not_modified service_id=${sid} count=${capped.length}`);
      return c.body(null, 304, { ETag: tag, 'X-Total-Count': total, 'Content-Language': 'en' });
    }
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: tag, 'X-Total-Count': total, 'Content-Language': 'en' });
  });

  // etag() rebuilds a 304 and drops every header not in retainedHeaders: list any header a 304 must carry.
  app.get('/maintenance', noStore, noSniff, varyAcceptEncoding, frameDeny, corpSameOrigin, echoRequestId, etag({ weak: true, retainedHeaders: [...RETAINED_304_HEADERS, 'x-content-type-options', 'x-frame-options', 'cross-origin-resource-policy', 'x-request-id', 'content-language'] }), rejectRepeatedQuery('maintenance.list_rejected'), validateQuery(allQuery), (c) => {
    const startedAt = performance.now();
    const q = c.req.valid('query');
    const rows = listFor(
      q.service_id,
      q.state,
      now(),
      q.since === undefined ? undefined : new Date(q.since),
      q.order,
      q.q,
    );
    c.header('X-Total-Count', String(rows.length));
    c.header('Content-Language', 'en');
    const skipped = q.offset ? rows.slice(q.offset) : rows;
    const capped = q.limit === undefined ? skipped : skipped.slice(0, q.limit);
    console.log(
      `maintenance.list since=${q.since === undefined ? '-' : canon(q.since)} limit=${q.limit ?? '-'} offset=${q.offset ?? '-'} state=${q.state ?? '-'} service_id=${q.service_id ?? '-'} order=${q.order ?? '-'} q_len=${q.q?.length ?? '-'} count=${capped.length} total=${rows.length} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.json(capped);
  });

  // Registered before `/maintenance/:id`, which would otherwise capture "overlaps" and 404.
  app.get('/maintenance/overlaps', noStore, noSniff, validateQuery(overlapsQuery), (c) => {
    const { from, to, service_id } = c.req.valid('query');
    const rows = loadMaintenanceWindows(db, {
      from: new Date(from),
      to: new Date(to),
      serviceId: service_id,
      excludeCanceled: true,
    });
    console.log(`maintenance.overlaps from=${canon(from)} to=${canon(to)} count=${rows.length} service_id=${service_id ?? '-'}`);
    c.header('X-Total-Count', String(rows.length));
    return c.json(rows.map((r) => toApi(r, now())));
  });

  const findParam = (raw: string): MaintenanceRow | undefined => {
    const id = parseId(raw);
    return id === undefined ? undefined : find(id);
  };
  const notFound = (raw: string) => ({ error: `maintenance window ${raw} not found` });

  app.get('/maintenance/:id', noSniff, (c) => {
    c.header('Cache-Control', 'no-store');
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    const body = JSON.stringify(toApi(row, now()));
    const tag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), tag)) {
      console.log(`maintenance.get_not_modified id=${row.id}`);
      return c.body(null, 304, { ETag: tag });
    }
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: tag });
  });

  app.patch('/maintenance/:id', async (c) => {
    if (!findParam(c.req.param('id'))) return c.json(notFound(c.req.param('id')), 404);
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const parsed = await parseJson(c, patchSchema);
    if (!parsed.ok) return parsed.response;
    // Read the window again: other requests may have changed it while the body was awaited. Nothing below awaits.
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    const body = parsed.data;
    const at = now();
    const state = maintenanceState(row, at);
    if (state === 'completed' || state === 'canceled') {
      return c.json({ error: `maintenance window ${row.id} is ${state} and cannot be edited` }, 409);
    }
    if (state === 'active' && body.starts_at !== undefined) {
      return c.json({ error: `maintenance window ${row.id} is active; starts_at cannot be changed` }, 409);
    }
    const starts_at = body.starts_at !== undefined ? canon(body.starts_at) : row.starts_at;
    const ends_at = body.ends_at !== undefined ? canon(body.ends_at) : row.ends_at;
    const bad = checkTimes(starts_at, ends_at);
    if (bad) return invalidRequest(c, bad.issues);
    if (state === 'scheduled' && body.starts_at !== undefined && at.getTime() - Date.parse(starts_at) > START_GRACE_MS) {
      return invalidRequest(c, invalid('starts_at must not be in the past', 'starts_at').issues);
    }
    if (state === 'active' && body.ends_at !== undefined && Date.parse(ends_at) <= at.getTime()) {
      return invalidRequest(c, invalid('ends_at must be after now for an active window', 'ends_at').issues);
    }
    const clash = overlapping(row.service_id, starts_at, ends_at, row.id);
    if (clash) return c.json(overlapRejected('edit', row.service_id, clash), 409);
    db.prepare(
      'UPDATE maintenance_windows SET title = ?, description = ?, starts_at = ?, ends_at = ?, updated_at = ? WHERE id = ?',
    ).run(body.title ?? row.title, body.description ?? row.description, starts_at, ends_at, at.toISOString(), row.id);
    const updated = find(row.id) as MaintenanceRow;
    log('maintenance.updated', updated);
    return c.json(toApi(updated, at));
  });

  app.post('/maintenance/:id/cancel', (c) => {
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    const at = now();
    const state = maintenanceState(row, at);
    if (state === 'canceled' || state === 'completed') {
      return c.json({ error: `maintenance window ${row.id} is ${state} and cannot be canceled` }, 409);
    }
    const ts = at.toISOString();
    db.prepare('UPDATE maintenance_windows SET canceled_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, row.id);
    const updated = find(row.id) as MaintenanceRow;
    log('maintenance.canceled', updated);
    return c.json(toApi(updated, at));
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/', maintenanceRoutes(d.db, d.now));
};
