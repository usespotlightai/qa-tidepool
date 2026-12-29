import { Hono } from 'hono';
import { z } from 'zod';
import type { Db, IncidentRow, ServiceRow } from '../db.js';
import { isValidIsoDate } from '../domain/oncall.js';
import { timestamp } from '../domain/timestamp.js';
import { currentServiceOnCall, type ServiceRotation } from '../domain/service-oncall.js';
import { invalidRequest, offsetQuerySchema, parseId, requireJson, validateJson } from '../validation.js';
import { statusSchema } from '../domain/types.js';
import { loadTagsFor } from '../incident-tags.js';
import { COLUMNS as INCIDENT_COLUMNS, severityQuerySchema } from './incidents.js';
import { limitQuerySchema } from './action-items.js';
import { deleteServiceRotation, loadServiceRotation, saveServiceRotation } from '../service-rotations.js';
import { etagMatches, weakEtag } from '../etag.js';
import { noStore, referrerPolicy } from '../http.js';
import type { RegisterFn } from './deps.js';

const SERVICE_COLUMNS = 'id, name, owner_team, priority, escalation_timeout_minutes, slo_target, archived_at';

const NAME_MAX = 100;
const OWNER_TEAM_MAX = 64;
const NAME_NO_LINE_BREAKS = new RegExp('^[^\\r\\n\\u2028\\u2029]*$', 'u');

const prioritySchema = z.number().int().min(1).max(5);
const escalationTimeoutSchema = z.number().int().min(1).max(1440);

const createSchema = z.object({
  name: z.string().regex(NAME_NO_LINE_BREAKS, 'must not contain line breaks').trim().min(1).max(NAME_MAX),
  owner_team: z.string().trim().min(1).max(OWNER_TEAM_MAX),
  priority: prioritySchema.optional(),
  escalation_timeout_minutes: escalationTimeoutSchema.optional(),
});

const patchSchema = createSchema
  .extend({
    escalation_timeout_minutes: escalationTimeoutSchema,
    slo_target: z.number().min(90).max(99.999),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field required' });

const incidentsQuerySchema = z.object({ status: statusSchema.optional(), severity: severityQuerySchema, offset: offsetQuerySchema.optional(), since: timestamp('since').optional(), ...limitQuerySchema.shape });

const pagingQuerySchema = z.object({ ...limitQuerySchema.shape, offset: offsetQuerySchema.optional() });

const archivedQuerySchema = z.enum(['true', 'false']);

const NAME_TAKEN = { error: 'service name already in use' };

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Error && (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

const rotationSchema = z.object({
  people: z
    .array(z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().max(254).email(),
        phone: z
          .string()
          .trim()
          .regex(/^\+[1-9]\d{6,14}$/, { message: 'must be E.164, e.g. +14155550123' })
          .nullish(),
      }))
    .min(1)
    .max(50)
    .refine((ps) => new Set(ps.map((p) => p.email.toLowerCase())).size === ps.length, {
      message: 'duplicate email',
    }),
  handover_weekday: z.enum(WEEKDAYS),
  start_date: z.string().refine(isValidIsoDate, { message: 'must be a valid YYYY-MM-DD date' }).optional(),
});

const rotationToApi = (r: ServiceRotation) => ({
  people: r.people,
  handover_weekday: WEEKDAYS[r.handover_weekday],
  start_date: r.start_date,
});

/** The initials of a person's name, as in "AS" for "Ana Silva". */
function initials(name: string): string {
  const [first = '', last = ''] = name.trim().split(/\s+/);
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

export function servicesRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const find = (id: number): ServiceRow | undefined =>
    db.prepare(`SELECT ${SERVICE_COLUMNS} FROM services WHERE id = ?`).get(id) as
      | ServiceRow
      | undefined;

  // The DB index folds ASCII case only; ingest folds all of Unicode. Compare the way ingest does too, so a
  // name that ingest would confuse with another service is refused. The index remains the race-free guard.
  const nameTaken = (name: string, exceptId?: number): boolean => {
    const key = name.trim().toLowerCase();
    const rows = db.prepare('SELECT id, name FROM services').all() as { id: number; name: string }[];
    return rows.some((r) => r.id !== exceptId && r.name.trim().toLowerCase() === key);
  };

  app.post('/', (c, next) => requireJson(c) ?? next(), validateJson(createSchema), (c) => {
    const { name, owner_team, priority, escalation_timeout_minutes } = c.get('body');
    if (nameTaken(name)) return c.json(NAME_TAKEN, 409);
    try {
      // Columns left out keep their defaults.
      const columns = ['name', 'owner_team'];
      const values: (string | number)[] = [name, owner_team];
      if (priority !== undefined) {
        columns.push('priority');
        values.push(priority);
      }
      if (escalation_timeout_minutes !== undefined) {
        columns.push('escalation_timeout_minutes');
        values.push(escalation_timeout_minutes);
      }
      const info = db
        .prepare(`INSERT INTO services (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...values);
      const row = find(Number(info.lastInsertRowid));
      console.info(`service.created id=${row?.id}`);
      c.header('Location', `/services/${row?.id}`);
      return c.json(row, 201);
    } catch (err) {
      if (isUniqueViolation(err)) return c.json(NAME_TAKEN, 409);
      throw err;
    }
  });

  app.get('/', noStore, referrerPolicy, (c) => {
    // Only limit, offset and priority are strict about repeats; a repeated q or team keeps today's behaviour.
    for (const name of ['limit', 'offset', 'priority']) {
      if ((c.req.queries(name)?.length ?? 0) > 1) {
        return invalidRequest(c, [{ code: 'custom', path: [name], message: `${name} must not be repeated` }]);
      }
    }
    const paging = pagingQuerySchema.safeParse({ limit: c.req.query('limit'), offset: c.req.query('offset') });
    if (!paging.success) return invalidRequest(c, paging.error.issues);
    const { limit, offset } = paging.data;
    const team = c.req.query('team');
    const sort = c.req.query('sort');
    if (sort !== undefined && sort !== 'name') return invalidRequest(c, [{ code: 'custom', path: ['sort'], message: "sort must be 'name'" }]);
    // Exact match only: an empty, 'yes', '1' or 'True' archived is a 400, not a silent false.
    const archivedRaw = c.req.query('archived');
    if (archivedRaw !== undefined && !archivedQuerySchema.safeParse(archivedRaw).success) {
      console.warn(`services.invalid_query param=archived value=${JSON.stringify(archivedRaw).slice(0, 32)}`);
      return invalidRequest(c, [{ code: 'custom', path: ['archived'], message: "archived must be 'true' or 'false'" }]);
    }
    // Exact match only: an empty value, 0, 6, 3.0, 03 or +3 is a 400.
    const priorityRaw = c.req.query('priority');
    if (priorityRaw !== undefined && !/^[1-5]$/.test(priorityRaw)) {
      console.warn(`services.invalid_query param=priority value=${JSON.stringify(priorityRaw).slice(0, 32)}`);
      return invalidRequest(c, [{ code: 'custom', path: ['priority'], message: 'priority must be an integer from 1 to 5' }]);
    }
    const priority = priorityRaw === undefined ? undefined : Number(priorityRaw);
    const orderBy = sort === 'name' ? 'LOWER(name), id' : 'id';
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (archivedRaw !== 'true') clauses.push('archived_at IS NULL');
    if (team) {
      clauses.push('owner_team = ?');
      params.push(team);
    }
    const ownerTeam = c.req.query('owner_team')?.trim();
    if (ownerTeam !== undefined) {
      if (!ownerTeam) return invalidRequest(c, [{ code: 'custom', path: ['owner_team'], message: 'must be a non-empty string' }]);
      clauses.push('owner_team = ?');
      params.push(ownerTeam);
    }
    // instr, not LIKE: % and _ in q stay literal. LOWER folds ASCII only, like the name index.
    const q = c.req.query('q')?.trim();
    if (q) {
      clauses.push('instr(LOWER(name), LOWER(?)) > 0');
      params.push(q);
    }
    if (priority !== undefined) {
      clauses.push('priority = ?');
      params.push(priority);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const paged = limit !== undefined || offset !== undefined;
    const rows = db
      .prepare(`SELECT ${SERVICE_COLUMNS} FROM services${where} ORDER BY ${orderBy}${paged ? ' LIMIT ? OFFSET ?' : ''}`)
      .all(...params, ...(paged ? [limit ?? -1, offset ?? 0] : []));
    const total = paged
      ? ((db.prepare(`SELECT COUNT(*) AS n FROM services${where}`).get(...params) as { n: number }).n)
      : rows.length;
    const body = JSON.stringify(rows);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`services.not_modified priority=${priority ?? '-'} count=${rows.length} total=${total}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total) });
    }
    console.log(`services.listed priority=${priority ?? '-'} count=${rows.length} total=${total}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total) });
  });

  // Archiving is idempotent: a repeat keeps the first archived_at.
  app.post('/:id/archive', (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    if (existing.archived_at === null) {
      db.prepare('UPDATE services SET archived_at = ? WHERE id = ?').run(now().toISOString(), existing.id);
    }
    console.info(`service.archived id=${existing.id}`);
    return c.json(find(existing.id));
  });

  app.post('/:id/unarchive', (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    db.prepare('UPDATE services SET archived_at = NULL WHERE id = ?').run(existing.id);
    console.info(`service.unarchived id=${existing.id}`);
    return c.json(find(existing.id));
  });

  // A non-numeric id never matches a service, so it is a plain 404.
  app.get('/:id', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const row = id === undefined ? undefined : find(id);
    return row ? c.json(row) : c.json({ error: `service ${c.req.param('id')} not found` }, 404);
  });

  app.get('/:id/stats', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const DAY_MS = 24 * 60 * 60 * 1000;
    const at = now().getTime();
    const since7 = new Date(at - 7 * DAY_MS).toISOString();
    const since30 = new Date(at - 30 * DAY_MS).toISOString();
    const by_severity = { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 };
    const openRows = db
      .prepare("SELECT severity, COUNT(*) AS n FROM incidents WHERE service_id = ? AND status != 'resolved' GROUP BY severity")
      .all(existing.id) as { severity: keyof typeof by_severity; n: number }[];
    for (const r of openRows) by_severity[r.severity] = r.n;
    const created = db
      .prepare(
        'SELECT COALESCE(SUM(created_at >= ?), 0) AS d7, COUNT(*) AS d30 FROM incidents WHERE service_id = ? AND created_at >= ?',
      )
      .get(since7, existing.id, since30) as { d7: number; d30: number };
    const resolved = db
      .prepare(
        'SELECT COALESCE(SUM(resolved_at >= ?), 0) AS d7, COUNT(*) AS d30 FROM incidents WHERE service_id = ? AND resolved_at >= ?',
      )
      .get(since7, existing.id, since30) as { d7: number; d30: number };
    const last = db
      .prepare(
        "SELECT id, resolved_at FROM incidents WHERE service_id = ? AND status = 'resolved' ORDER BY resolved_at DESC, id DESC LIMIT 1",
      )
      .get(existing.id) as { id: number; resolved_at: string } | undefined;
    const newest = db
      .prepare('SELECT id, status, created_at FROM incidents WHERE service_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get(existing.id) as { id: number; status: string; created_at: string } | undefined;
    const owner = db
      .prepare('SELECT owner_name FROM incidents WHERE service_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get(existing.id) as { owner_name: string | null } | undefined;
    console.info(`service.stats id=${existing.id}`);
    return c.json({
      service_id: existing.id,
      open: { total: openRows.reduce((t, r) => t + r.n, 0), by_severity },
      created: { last_7_days: created.d7, last_30_days: created.d30 },
      resolved: { last_7_days: resolved.d7, last_30_days: resolved.d30 },
      last_resolved: last ?? null,
      last_incident_at: newest?.created_at ?? null,
      last_incident: newest ?? null,
      last_incident_owner_initials: owner?.owner_name ? initials(owner.owner_name) : null,
    });
  });

  // The 404 is checked before the query, like the other service routes.
  app.get('/:id/incidents', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    // queries() keeps every value of a repeated key; status stays first-value-wins as before.
    const raw = c.req.queries();
    if ((raw.since?.length ?? 0) > 1) return invalidRequest(c, [{ code: 'custom', path: ['since'], message: 'since must not be repeated' }]);
    const parsed = incidentsQuerySchema.safeParse({ status: raw.status?.[0], severity: raw.severity, limit: raw.limit?.[0], offset: raw.offset?.[0], since: raw.since?.[0] });
    if (!parsed.success) return invalidRequest(c, parsed.error.issues);
    const { status, limit, offset, since } = parsed.data;
    const sinceIso = since === undefined ? undefined : new Date(since).toISOString();
    const severity = [...new Set(parsed.data.severity ?? [])];
    const clauses = ['service_id = ?'];
    const params: (string | number)[] = [existing.id];
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (severity.length > 0) {
      clauses.push(`severity IN (${severity.map(() => '?').join(',')})`);
      params.push(...severity);
    }
    if (sinceIso !== undefined) {
      clauses.push('created_at >= ?');
      params.push(sinceIso);
    }
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM incidents WHERE ${clauses.join(' AND ')}`).get(...params) as { total: number };
    const limitSql = limit === undefined ? '' : ' LIMIT ?';
    const offsetSql = offset !== undefined ? `${limitSql === '' ? ' LIMIT -1' : ''} OFFSET ?` : '';
    const sqlParams = [...params, ...(limit === undefined ? [] : [limit]), ...(offset === undefined ? [] : [offset])];
    const rows = db
      .prepare(`SELECT ${INCIDENT_COLUMNS} FROM incidents WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, id DESC${limitSql}${offsetSql}`)
      .all(...sqlParams) as IncidentRow[];
    const tags = loadTagsFor(db, rows.map((r) => r.id));
    console.log(`services.incidents.list service=${existing.id} status=${status ?? '-'} severity=${severity.length > 0 ? severity.join(',') : '-'} since=${sinceIso ?? '-'} limit=${limit ?? '-'} offset=${offset ?? '-'} count=${rows.length} total=${total}`);
    return c.json(rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] })), 200, { 'X-Total-Count': String(total) });
  });

  app.patch('/:id', (c, next) => requireJson(c) ?? next(), validateJson(patchSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const body = c.get('body');
    const name = body.name ?? existing.name;
    const owner_team = body.owner_team ?? existing.owner_team;
    const priority = body.priority ?? existing.priority;
    const escalation_timeout_minutes =
      body.escalation_timeout_minutes ?? existing.escalation_timeout_minutes;
    const slo_target = body.slo_target ?? existing.slo_target;
    if (body.name !== undefined && nameTaken(name, existing.id)) return c.json(NAME_TAKEN, 409);
    try {
      db.prepare(
        'UPDATE services SET name = ?, owner_team = ?, priority = ?, escalation_timeout_minutes = ?, slo_target = ? WHERE id = ?',
      ).run(
        name,
        owner_team,
        priority,
        escalation_timeout_minutes,
        slo_target,
        existing.id,
      );
    } catch (err) {
      if (isUniqueViolation(err)) return c.json(NAME_TAKEN, 409);
      throw err;
    }
    console.info(`service.updated id=${existing.id} fields=${Object.keys(body).join(',')}`);
    return c.json(find(existing.id));
  });

  app.put('/:id/rotation', validateJson(rotationSchema), (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const body = c.get('body');
    saveServiceRotation(db, existing.id, {
      people: body.people,
      handover_weekday: WEEKDAYS.indexOf(body.handover_weekday),
      start_date: body.start_date ?? now().toISOString().slice(0, 10),
    });
    console.info(`service.rotation.saved id=${existing.id} people=${body.people.length}`);
    const saved = loadServiceRotation(db, existing.id);
    return c.json(saved ? rotationToApi(saved) : undefined);
  });

  app.get('/:id/rotation', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const rotation = loadServiceRotation(db, existing.id);
    if (!rotation) return c.json({ error: `no rotation for service ${existing.id}` }, 404);
    return c.json(rotationToApi(rotation));
  });

  app.delete('/:id/rotation', (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    if (!deleteServiceRotation(db, existing.id)) {
      return c.json({ error: `no rotation for service ${existing.id}` }, 404);
    }
    console.info(`service.rotation.deleted id=${existing.id}`);
    return c.body(null, 204);
  });

  app.get('/:id/on-call', noStore, (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const rotation = loadServiceRotation(db, existing.id);
    if (!rotation) return c.json({ error: `no rotation for service ${existing.id}` }, 404);
    const onCall = currentServiceOnCall(rotation, now());
    if (!onCall) return c.json({ error: 'rotation has not started' }, 404);
    return c.json({ service_id: existing.id, ...onCall });
  });

  app.delete('/:id', (c) => {
    const id = parseId(c.req.param('id'));
    const existing = id === undefined ? undefined : find(id);
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM incidents WHERE service_id = ?').get(existing.id) as { n: number };
    if (n > 0) {
      console.info(`service.delete refused service=${existing.id} reason=has_incidents count=${n}`);
      const archiveUrl = `/services/${existing.id}/archive`;
      return c.json(
        {
          error: `service has incidents (${n}); archive it instead with POST ${archiveUrl}`,
          incident_count: n,
          archive_url: archiveUrl,
        },
        409,
      );
    }
    db.prepare('DELETE FROM services WHERE id = ?').run(existing.id);
    console.info(`service.deleted id=${existing.id}`);
    return c.body(null, 204);
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/services', servicesRoutes(d.db, d.now));
};
