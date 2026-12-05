import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { actorHeader, invalidRequest, offsetQuerySchema, parseId, requireJson, validateJson, validateQuery } from '../validation.js';
import { echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import { etagMatches, weakEtag } from '../etag.js';
import type { Db, IncidentRow } from '../db.js';
import { decodeCursor, encodeCursor } from '../domain/incident-cursor.js';
import { currentOnCall } from '../domain/oncall.js';
import { nextStatus, type TransitionAction } from '../domain/transitions.js';
import { severityRank, severitySchema, statusSchema } from '../domain/types.js';
import { currentServiceOnCall } from '../domain/service-oncall.js';
import { loadServiceRotation } from '../service-rotations.js';
import { loadRotation } from './oncall.js';
import { activeWindowAt } from '../domain/maintenance.js';
import { loadMaintenanceWindows } from './maintenance.js';
import { addTimelineEntry } from '../timeline.js';
import { loadWatchers, replaceWatchers, watchersSchema } from '../incident-watchers.js';
import { countEscalations } from '../escalations.js';
import { burstsBySource, loadTags, loadTagsFor, patchTags, replaceTags, tagListSchema, tagsDeltaSchema, tagsSchema, TAG_LIMIT } from '../incident-tags.js';
import { incidentEventData, recordEvent, type EventRow } from '../webhook-events.js';
import { timestamp } from '../domain/timestamp.js';
import type { RegisterFn } from './deps.js';

// Titles longer than this are cut by the pager, so refuse them.
export const TITLE_LIMIT = 200;

// Responder names longer than this are refused, like other free-text fields.
export const RESPONDER_MAX = 100;

// Owner name and email length limits (after trimming).
export const OWNER_NAME_LIMIT = 100;
export const OWNER_EMAIL_LIMIT = 254;

const createSchema = z.object({
  service_id: z.number().int().positive(),
  title: z.string().trim().min(1).max(TITLE_LIMIT),
  severity: severitySchema,
  responder: z.string().trim().min(1).max(RESPONDER_MAX).optional(),
  // Deprecated alias for responder, accepted for one release.
  assignee: z.string().trim().min(1).max(RESPONDER_MAX).optional(),
  force_severity: z.boolean().default(false),
  // Same rules as PUT /incidents/:id/tags; absent means no tags.
  tags: tagListSchema.optional(),
});

// Strict: status, timestamps and id are rejected as unrecognized keys (400).
// Transitions belong to their own endpoints.
const patchSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(TITLE_LIMIT),
    severity: severitySchema,
    responder: z.string().trim().min(1).max(RESPONDER_MAX).nullable(),
    // Deprecated alias for responder, accepted for one release.
    assignee: z.string().trim().min(1).max(RESPONDER_MAX).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field required' });

// Optional body of POST /incidents/:id/acknowledge, /resolve and /reopen; the note lands on the timeline.
const transitionNoteSchema = z.strictObject({ note: z.string().trim().min(1).max(1000).optional() });

// Default list hides incidents resolved more than this many days ago.
export const OLD_RESOLVED_DAYS = 30;

export const MAX_PAGE_LIMIT = 200;

// Owner is a both-or-neither pair; `null` clears it.
const ownerSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(OWNER_NAME_LIMIT),
    email: z.string().trim().email().max(OWNER_EMAIL_LIMIT),
  })
  .nullable();

// Repeatable (OR); a lone value arrives as a string. An invalid value is a 400.
export const severityQuerySchema = z
  .preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(severitySchema).min(1))
  .optional();

const listQuerySchema = z.object({
  service_id: z.coerce.number().int().positive().optional(),
  status: statusSchema.optional(),
  severity: severityQuerySchema,
  owner: z.string().trim().min(1).optional(),
  responder: z.string().trim().min(1).optional(),
  // Deprecated alias for responder, accepted for one release.
  assignee: z.string().trim().min(1).optional(),
  unassigned: z.literal('true').optional(),
  // Inclusive, ISO-8601 with an offset (encode `+` as %2B in a query string).
  created_after: timestamp('created_after').optional(),
  created_before: timestamp('created_before').optional(),
  // Inclusive lower bound like created_after; when both are sent the later one wins.
  since: timestamp('since').optional(),
  // Direction of the created_at ordering; ties break on id in the same direction.
  order: z.enum(['asc', 'desc']).optional(),
  // Repeatable; a lone value arrives as a string. Trimmed only: stored tags are lower-case
  // [a-z0-9:_-], so anything else simply matches nothing.
  tag: z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(z.string().trim())).optional(),
  // Trimmed, case-insensitive substring of the title; blank, empty or repeated is a 400. Longer than
  // TITLE_LIMIT cannot match any title.
  q: z.string().trim().min(1).max(TITLE_LIMIT).optional(),
  // Trimmed, case-insensitive exact match on a watcher email; blank, empty, repeated or longer than 254 is a 400.
  // No format check: a malformed value simply matches nothing.
  watcher: z.string().trim().min(1).max(254).optional(),
  // Only `true` is accepted; absent hides resolved incidents older than OLD_RESOLVED_DAYS.
  include_old: z.literal('true').optional(),
  paged: z.literal('true').optional(),
  limit: z.string().optional(),
  cursor: z.string().optional(),
  offset: offsetQuerySchema.optional(),
}).strict();

// Only read when paged=true; without it a stray limit or cursor from an old client is ignored.
const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT, `limit must be at most ${MAX_PAGE_LIMIT}`).default(100),
  cursor: z.string().min(1).optional(),
});

// Caps the bare list (no paged=true); paged=true keeps its own 1..200 limit.
const LIST_LIMIT_MSG = 'limit must be an integer between 1 and 100';
const listLimitSchema = z.coerce
  .number(LIST_LIMIT_MSG)
  .int(LIST_LIMIT_MSG)
  .min(1, LIST_LIMIT_MSG)
  .max(100, LIST_LIMIT_MSG);

type ResponderResult<T> = { ok: true; value: T | undefined } | { ok: false };

/** Folds the deprecated `assignee` alias into `responder`. Both given must match; otherwise the caller answers 400. */
function resolveResponder<T extends string | null>(
  c: Context,
  body: { responder?: T; assignee?: T },
): ResponderResult<T> {
  const { responder, assignee } = body;
  if (assignee === undefined) return { ok: true, value: responder };
  if (responder !== undefined && responder !== assignee) return { ok: false };
  if (responder === undefined) console.warn(`deprecated field assignee used route=${c.req.routePath}`);
  return { ok: true, value: assignee };
}

const MISMATCH = { error: 'responder and assignee must match' };

export const COLUMNS =
  'id, service_id, title, severity, status, created_at, acknowledged_at, resolved_at, responder, resolved_by, acknowledged_by, owner_name, owner_email';

export const findIncident = (db: Db, id: number): IncidentRow | undefined =>
  db.prepare(`SELECT ${COLUMNS} FROM incidents WHERE id = ?`).get(id) as IncidentRow | undefined;

export function incidentsRoutes(db: Db, now: () => Date = () => new Date()): Hono {
  const app = new Hono();

  const find = (
    id: number,
  ): (IncidentRow & { service_name: string; tags: string[]; watchers: string[]; escalationCount: number }) | undefined => {
    const row = findIncident(db, id);
    if (!row) return undefined;
    // service_id is NOT NULL REFERENCES services and services are archived, never deleted.
    const service = db.prepare('SELECT name FROM services WHERE id = ?').get(row.service_id) as { name: string };
    return {
      ...row,
      service_name: service.name,
      tags: loadTags(db, id),
      watchers: loadWatchers(db, id),
      escalationCount: countEscalations(db, id),
    };
  };

  const logRecorded = (event: EventRow, row: IncidentRow, deliveries: number): void => {
    console.info(
      `webhook.event recorded type=${event.type} incident=${row.id} service=${row.service_id} event=${event.id} deliveries=${deliveries}`,
    );
  };

  app.post('/', (c, next) => requireJson(c) ?? next(), validateJson(createSchema), (c) => {
    const { service_id, title, severity, force_severity, tags, ...names } = c.get('body');
    const resolved = resolveResponder(c, names);
    if (!resolved.ok) return c.json(MISMATCH, 400);
    const responder = resolved.value;
    const service = db
      .prepare('SELECT id, owner_team, archived_at FROM services WHERE id = ?')
      .get(service_id) as { id: number; owner_team: string; archived_at: string | null } | undefined;
    // The id is in the body, not the URL, so an unknown service is a 400, not a 404.
    if (!service) {
      return invalidRequest(c, [
        { code: 'custom', path: ['service_id'], message: `service ${service_id} not found` },
      ]);
    }
    if (service.archived_at !== null) {
      console.info(`incident.create refused service=${service.id} reason=archived`);
      return c.json({ error: `service ${service.id} is archived` }, 409);
    }
    const at = now();
    // The service's own rotation wins, then the team rotation; a rotation that has
    // not started yet falls through, and no match leaves the responder null.
    let assigned = responder ?? null;
    if (responder === undefined) {
      const serviceRotation = loadServiceRotation(db, service.id);
      const serviceOnCall = serviceRotation && currentServiceOnCall(serviceRotation, at);
      if (serviceOnCall) {
        assigned = serviceOnCall.person.name;
      } else {
        const rotation = loadRotation(db, service.owner_team);
        assigned = (rotation && currentOnCall(rotation, at)?.person) || null;
      }
    }
    // New SEV1/SEV2 incidents on a service in planned maintenance are stored as SEV3
    // unless force_severity is set. PATCH is never capped.
    const active =
      severity === 'SEV1' || severity === 'SEV2'
        ? activeWindowAt(loadMaintenanceWindows(db, { serviceId: service_id }), at)
        : undefined;
    const window = force_severity ? undefined : active;
    const stored = window ? 'SEV3' : severity;
    const { id, recorded } = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO incidents (service_id, title, severity, severity_rank, status, created_at, responder)
           VALUES (?, ?, ?, ?, 'triggered', ?, ?)`,
        )
        .run(service_id, title, stored, severityRank(stored), at.toISOString(), assigned);
      const newId = Number(info.lastInsertRowid);
      if (window) {
        addTimelineEntry(
          db,
          newId,
          'note',
          `Severity capped from ${severity} to SEV3: service is in planned maintenance`,
          undefined,
          at,
        );
      }
      if (tags && tags.length > 0) replaceTags(db, newId, tags, at);
      const row = find(newId) as IncidentRow;
      const recorded = recordEvent(
        db,
        { type: 'incident.created', service_id: row.service_id, data: incidentEventData(row) },
        at,
      );
      return { id: newId, recorded };
    })();
    logRecorded(recorded.event, find(id) as IncidentRow, recorded.deliveries.length);
    if (tags && tags.length > 0) {
      console.info(`incident.create tags incident=${id} count=${tags.length}`);
    }
    if (window) {
      console.info(
        `severity cap applied incident=${id} service=${service_id} from=${severity} window=${window.id}`,
      );
    }
    if (force_severity && active) {
      console.info(
        `incident.severity_cap_bypassed incident=${id} service=${service_id} severity=${severity} window=${active.id}`,
      );
    }
    c.header('Location', `/incidents/${id}`);
    return c.json({ ...find(id), severity_capped_from: window ? severity : null }, 201);
  });

  app.get('/', noStore, noSniff, frameDeny, referrerPolicy, varyAcceptEncoding, echoRequestId, validateQuery(listQuerySchema), (c) => {
    const startedAt = performance.now();
    const { service_id, status, severity, owner, assignee, unassigned, tag, q, watcher, created_after, created_before, since, paged, include_old, order, offset } = c.req.valid('query');
    const dir = order === 'asc' ? 'ASC' : 'DESC';
    const cmp = order === 'asc' ? '>' : '<';
    let page: { limit: number; cursor: ReturnType<typeof decodeCursor> } | undefined;
    if (paged !== undefined) {
      const { limit, cursor } = c.req.valid('query');
      const parsed = pageQuerySchema.safeParse({ limit, cursor });
      if (!parsed.success) return invalidRequest(c, parsed.error.issues);
      const decoded = parsed.data.cursor === undefined ? undefined : decodeCursor(parsed.data.cursor);
      if (parsed.data.cursor !== undefined && decoded === undefined) {
        return invalidRequest(c, [{ code: 'custom', path: ['cursor'], message: 'invalid cursor' }]);
      }
      page = { limit: parsed.data.limit, cursor: decoded };
    }
    let cap: number | undefined;
    const rawLimit = c.req.valid('query').limit;
    if (paged === undefined && rawLimit !== undefined) {
      // z.coerce turns '' into 0, which fails min(1).
      const parsed = listLimitSchema.safeParse(rawLimit);
      if (!parsed.success) return invalidRequest(c, parsed.error.issues.map((i) => ({ ...i, path: ['limit'] })));
      cap = parsed.data;
    }
    const queryResponder = c.req.valid('query').responder;
    // The filter matches case-insensitively, so the alias must match the same way.
    if (
      assignee !== undefined &&
      queryResponder !== undefined &&
      queryResponder.toLowerCase() !== assignee.toLowerCase()
    ) {
      return c.json(MISMATCH, 400);
    }
    if (assignee !== undefined && queryResponder === undefined) {
      console.warn(`deprecated field assignee used route=${c.req.routePath}`);
    }
    const responder = queryResponder ?? assignee;
    if (responder !== undefined && unassigned !== undefined) {
      return c.json({ error: 'responder and unassigned cannot be combined' }, 400);
    }
    // created_at is stored as UTC toISOString() text, so compare against normalized values only.
    const createdAfterIso = created_after === undefined ? undefined : new Date(created_after).toISOString();
    const sinceIso = since === undefined ? undefined : new Date(since).toISOString();
    const afterIso = createdAfterIso === undefined || (sinceIso !== undefined && sinceIso > createdAfterIso) ? sinceIso : createdAfterIso;
    const beforeIso = created_before === undefined ? undefined : new Date(created_before).toISOString();
    if (afterIso !== undefined && beforeIso !== undefined && afterIso > beforeIso) {
      return invalidRequest(c, [
        afterIso === sinceIso
          ? { code: 'custom', path: ['since'], message: 'since must not be after created_before' }
          : { code: 'custom', path: ['created_after'], message: 'created_after must not be after created_before' },
      ]);
    }
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (afterIso !== undefined) {
      clauses.push('created_at >= ?');
      params.push(afterIso);
    }
    if (beforeIso !== undefined) {
      clauses.push('created_at <= ?');
      params.push(beforeIso);
    }
    if (include_old === undefined) {
      // resolved_at is UTC ISO text; NULL (unresolved or reopened) is never hidden.
      clauses.push('(resolved_at IS NULL OR resolved_at >= ?)');
      params.push(new Date(now().getTime() - OLD_RESOLVED_DAYS * 86_400_000).toISOString());
    }
    if (service_id !== undefined) {
      clauses.push('service_id = ?');
      params.push(service_id);
    }
    if (status !== undefined) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (severity !== undefined) {
      const severities = [...new Set(severity)];
      clauses.push(`severity IN (${severities.map(() => '?').join(',')})`);
      params.push(...severities);
    }
    if (owner !== undefined) {
      // Matches idx_incidents_owner_email; unowned rows are NULL and never match.
      clauses.push('LOWER(owner_email) = LOWER(?)');
      params.push(owner);
    }
    if (responder !== undefined) {
      // NULL (unassigned) never matches.
      clauses.push('LOWER(responder) = LOWER(?)');
      params.push(responder);
    }
    if (unassigned !== undefined) clauses.push('responder IS NULL');
    if (tag !== undefined) {
      // AND over the distinct tags; uses idx_incident_tags_tag and cannot duplicate rows.
      const tags = [...new Set(tag)];
      clauses.push(
        `id IN (SELECT incident_id FROM incident_tags WHERE tag IN (${tags.map(() => '?').join(',')}) GROUP BY incident_id HAVING COUNT(DISTINCT tag) = ?)`,
      );
      params.push(...tags, tags.length);
    }
    if (q !== undefined) {
      // instr, not LIKE: % and _ stay literal with no escaping (same as GET /services?q=).
      clauses.push('instr(LOWER(title), LOWER(?)) > 0');
      params.push(q);
    }
    if (watcher !== undefined) {
      // Subquery, not a JOIN, so an incident is never duplicated and COUNT(*) stays right.
      clauses.push('id IN (SELECT incident_id FROM incident_watchers WHERE LOWER(email) = LOWER(?))');
      params.push(watcher);
    }
    // X-Total-Count: the matches before paging, so taken before the cursor clause is added (a position, not
    // a filter). Its own COUNT, since limit, offset and the cursor all shrink the returned rows.
    const filterWhere = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM incidents ${filterWhere}`).get(...params) as {
      total: number;
    };
    if (page?.cursor !== undefined) {
      clauses.push(`(created_at ${cmp} ? OR (created_at = ? AND id ${cmp} ?))`);
      params.push(page.cursor.created_at, page.cursor.created_at, page.cursor.id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    // One extra row tells us whether another page exists.
    const limitSql = page ? ` LIMIT ${page.limit + 1}` : cap !== undefined ? ` LIMIT ${cap}` : '';
    // SQLite needs a LIMIT before OFFSET; -1 means no limit.
    const offsetSql = offset ? `${limitSql === '' ? ' LIMIT -1' : ''} OFFSET ${offset}` : '';
    const found = db
      .prepare(`SELECT ${COLUMNS} FROM incidents ${where} ORDER BY created_at ${dir}, id ${dir}${limitSql}${offsetSql}`)
      .all(...params) as IncidentRow[];
    const hasNext = page !== undefined && found.length > page.limit;
    const rows = hasNext ? found.slice(0, page?.limit) : found;
    const tags = loadTagsFor(
      db,
      rows.map((r) => r.id),
    );
    console.log(`incidents.list since=${sinceIso ?? '-'} created_after=${createdAfterIso ?? '-'} created_before=${beforeIso ?? '-'} include_old=${include_old !== undefined} order=${order ?? '-'} offset=${offset ?? '-'} q_len=${q?.length ?? '-'} watcher_set=${watcher !== undefined} count=${rows.length} ms=${Math.round(performance.now() - startedAt)}`);
    for (const burst of burstsBySource(rows, tags)) console.log(`incidents.burst ${burst}`);
    const items = rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] }));
    const respond = (payload: unknown) => {
      const body = JSON.stringify(payload);
      const etag = weakEtag(body);
      if (etagMatches(c.req.header('if-none-match'), etag)) {
        console.log(`incidents.not_modified paged=${page !== undefined} count=${rows.length}`);
        return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
      }
      return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    };
    if (!page) {
      console.info(`incidents.list.legacy limit=${cap ?? '-'} offset=${offset ?? '-'} q_len=${q?.length ?? '-'} watcher_set=${watcher !== undefined} total=${total}`);
      return respond(items);
    }
    const last = rows[rows.length - 1];
    console.info(
      `incidents.list paged=true order=${order ?? '-'} limit=${page.limit} offset=${offset ?? '-'} returned=${rows.length} has_next=${hasNext} cursor=${page.cursor !== undefined} q_len=${q?.length ?? '-'} watcher_set=${watcher !== undefined} total=${total}`,
    );
    return respond({ items, next_cursor: hasNext && last ? encodeCursor(last) : null });
  });

  // A non-numeric id never matches an incident, so it is a plain 404.
  app.get('/:id', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : find(id);
    if (!row) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const pm = db.prepare('SELECT id FROM postmortems WHERE incident_id = ?').get(row.id) as { id: number } | undefined;
    const body = JSON.stringify({ ...row, postmortem_id: pm?.id ?? null });
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`incident.not_modified id=${row.id}`);
      return c.body(null, 304, { ETag: etag });
    }
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag });
  });

  app.patch('/:id', validateJson(patchSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const body = c.get('body');
    const resolved = resolveResponder(c, body);
    if (!resolved.ok) return c.json(MISMATCH, 400);
    const header = actorHeader(c);
    if (!header.ok) return header.response;
    const severity = body.severity ?? existing.severity;
    const severityChanged = severity !== existing.severity;
    const newResponder = resolved.value === undefined ? existing.responder : resolved.value;
    const changed: string[] = [];
    if (body.title !== undefined && body.title !== existing.title) changed.push('title');
    if (severityChanged) changed.push('severity');
    if (resolved.value !== undefined && newResponder !== existing.responder) changed.push('responder');
    db.transaction(() => {
      db.prepare(
        'UPDATE incidents SET title = ?, severity = ?, severity_rank = ?, responder = ? WHERE id = ?',
      ).run(
        body.title ?? existing.title,
        severity,
        severityRank(severity),
        newResponder,
        existing.id,
      );
      if (severityChanged) {
        addTimelineEntry(
          db,
          existing.id,
          'note',
          `Severity changed from ${existing.severity} to ${severity}`,
          header.value,
          now(),
        );
      }
    })();
    if (severityChanged) {
      console.info(
        `incident.severity_changed incident=${existing.id} from=${existing.severity} to=${severity} by=${header.value ?? 'none'}`,
      );
    }
    if (changed.length > 0) {
      console.info(`incident.updated incident=${existing.id} fields=${changed.join(',')}`);
    }
    return c.json(find(existing.id));
  });

  app.patch('/:id/owner', validateJson(ownerSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const body = c.get('body');
    const label = (name: string, email: string) => `${name} <${email}>`;
    const prev =
      existing.owner_name !== null && existing.owner_email !== null
        ? label(existing.owner_name, existing.owner_email)
        : null;
    const unchanged = body
      ? existing.owner_name === body.name && existing.owner_email?.toLowerCase() === body.email.toLowerCase()
      : prev === null;
    let action: 'set' | 'changed' | 'cleared' | 'noop' = 'noop';
    if (!unchanged) action = !body ? 'cleared' : prev === null ? 'set' : 'changed';
    db.transaction(() => {
      db.prepare('UPDATE incidents SET owner_name = ?, owner_email = ? WHERE id = ?').run(
        body ? body.name : null,
        body ? body.email : null,
        existing.id,
      );
      if (action === 'noop') return;
      const next = body ? label(body.name, body.email) : '';
      const text =
        action === 'set'
          ? `Owner set to ${next}`
          : action === 'changed'
            ? `Owner changed from ${prev} to ${next}`
            : `Owner cleared (was ${prev})`;
      addTimelineEntry(db, existing.id, 'note', text, undefined, now());
    })();
    console.info(`incident.owner_set incident=${existing.id} action=${action}`);
    return c.json(find(existing.id));
  });

  app.put('/:id/tags', validateJson(tagsSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const result = replaceTags(db, existing.id, c.get('body').tags, now());
    console.info(
      `incident.tags_set incident=${existing.id} count=${result.tags.length} changed=${result.changed}`,
    );
    return c.json(find(existing.id));
  });

  app.patch('/:id/tags', validateJson(tagsDeltaSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const { add = [], remove = [] } = c.get('body');
    const result = patchTags(db, existing.id, add, remove, now());
    if (result.over) {
      return invalidRequest(c, [{ code: 'custom', path: ['add'], message: `at most ${TAG_LIMIT} tags` }]);
    }
    console.info(
      `incident.tags_patched incident=${existing.id} added=${add.length} removed=${remove.length} count=${result.tags.length} changed=${result.changed}`,
    );
    return c.json(find(existing.id));
  });

  app.put('/:id/watchers', validateJson(watchersSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const result = replaceWatchers(db, existing.id, c.get('body').watchers, now());
    console.info(
      `incident.watchers_set incident=${existing.id} count=${result.watchers.length} changed=${result.changed} added=${result.added.length} removed=${result.removed.length}`,
    );
    return c.json(find(existing.id));
  });

  const transition = (action: TransitionAction) => async (c: Context) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const header = actorHeader(c);
    if (!header.ok) return header.response;
    // Every transition reads an optional body with a note. Checked before the 409 state check.
    let note: string | undefined;
    const text = (await c.req.text().catch(() => '')).trim();
    let raw: unknown = {};
    if (text !== '') {
      try {
        raw = JSON.parse(text);
      } catch {
        raw = undefined;
      }
    }
    const parsed = transitionNoteSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest(c, parsed.error.issues);
    note = parsed.data.note;
    const result = nextStatus(existing.status, existing.severity, action);
    if (!result.ok) return c.json({ error: result.reason }, 409);
    const at = now();
    const changedAt = at.toISOString();
    // Actor: X-Tidepool-User (blank counts as absent), else the responder, else NULL.
    const actor = header.value || existing.responder || null;
    const recorded = db.transaction(() => {
      const info =
        action === 'reopen'
          ? db
              .prepare(
                'UPDATE incidents SET status = ?, resolved_at = NULL, resolved_by = NULL, acknowledged_at = NULL, acknowledged_by = NULL WHERE id = ? AND status = ?',
              )
              .run(result.next, existing.id, existing.status)
          : action === 'resolve'
          ? db
              .prepare('UPDATE incidents SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ? AND status = ?')
              .run(result.next, changedAt, actor, existing.id, existing.status)
          : db
              .prepare('UPDATE incidents SET status = ?, acknowledged_at = ?, acknowledged_by = ? WHERE id = ? AND status = ?')
              .run(result.next, changedAt, actor, existing.id, existing.status);
      // A concurrent request already moved the incident: record nothing.
      if (info.changes === 0) return undefined;
      addTimelineEntry(
        db,
        existing.id,
        'status_change',
        action === 'acknowledge'
          ? 'Incident acknowledged'
          : action === 'reopen'
            ? 'Incident reopened'
            : 'Incident resolved',
        actor ?? undefined,
        at,
      );
      if (note !== undefined) addTimelineEntry(db, existing.id, 'note', note, actor ?? undefined, at);
      const row = find(existing.id) as IncidentRow;
      return recordEvent(
        db,
        {
          type:
            action === 'acknowledge'
              ? 'incident.acknowledged'
              : action === 'reopen'
                ? 'incident.reopened'
                : 'incident.resolved',
          service_id: row.service_id,
          data: incidentEventData(row),
        },
        at,
      );
    })();
    if (!recorded) {
      const error =
        action === 'acknowledge'
          ? 'incident already acknowledged'
          : action === 'reopen'
            ? 'incident is not resolved'
            : 'incident already resolved';
      return c.json({ error }, 409);
    }
    if (note !== undefined) {
      console.info(
        `incident.${action === 'reopen' ? 'reopened' : action === 'resolve' ? 'resolved' : 'acknowledged'}_with_note incident=${existing.id} note_len=${note.length}`,
      );
    }
    if (action === 'acknowledge') console.info(`incident.acknowledged incident=${existing.id} by=${actor ?? 'none'}`);
    if (action === 'resolve') console.info(`incident.resolved incident=${existing.id} by=${actor ?? 'none'}`);
    if (action === 'reopen') console.info(`incident.reopened incident=${existing.id} by=${actor ?? 'none'}`);
    if (action === 'resolve') console.info(`incident.resolved incident=${existing.id} by=${actor ?? 'none'}`);
    logRecorded(recorded.event, find(existing.id) as IncidentRow, recorded.deliveries.length);
    return c.json(find(existing.id));
  };

  app.post('/:id/acknowledge', transition('acknowledge'));
  app.post('/:id/resolve', transition('resolve'));
  app.post('/:id/reopen', transition('reopen'));

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', incidentsRoutes(d.db, d.now));
};
