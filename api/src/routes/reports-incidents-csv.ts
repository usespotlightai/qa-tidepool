import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { noStore } from '../http.js';
import { invalidRequest, validateQuery } from '../validation.js';
import { INCIDENT_CSV_COLUMNS, INCIDENT_CSV_TEXT_COLUMNS, toCsv } from '../domain/csv.js';
import { timestamp } from '../domain/timestamp.js';
import { NOT_LOADTEST } from '../reports.js';
import { severitySchema, statusSchema } from '../domain/types.js';
import { tagSchema } from '../incident-tags.js';
import type { RegisterFn } from './deps.js';

const MAX_RANGE_MS = 366 * 86_400_000;

const querySchema = z.object({
  from: timestamp('from'),
  to: timestamp('to'),
  team: z.string().min(1).optional(),
  service_id: z.coerce.number().int().positive().optional(),
  include_loadtest: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  // Repeatable (OR), same as GET /incidents; a lone value arrives as a string. An invalid value is a 400.
  severity: z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(severitySchema).min(1)).optional(),
  // Repeatable (OR), like severity. An invalid value is a 400.
  status: z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(statusSchema).min(1)).optional(),
  // Repeatable (OR within the parameter, unlike GET /incidents?tag=). A malformed value is a 400.
  tag: z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(tagSchema).min(1)).optional(),
});

type CsvRow = Record<(typeof INCIDENT_CSV_COLUMNS)[number], string | number | null>;

export function reportsIncidentsCsvRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', noStore, validateQuery(querySchema), (c) => {
    const q = c.req.valid('query');
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (from.getTime() > to.getTime()) return invalidRequest(c, [{ code: 'custom', path: ['from'], message: 'from must not be after to' }]);
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      return invalidRequest(c, [
        { code: 'custom', path: ['to'], message: 'range between from and to must not exceed 366 days' },
      ]);
    }
    const startedAt = performance.now();
    // created_at is stored as UTC toISOString() text, so compare against normalized values only.
    const fromIso = from.toISOString();
    const toIso = to.toISOString();
    const where = ['i.created_at >= ?', 'i.created_at <= ?'];
    const params: (string | number)[] = [fromIso, toIso];
    if (q.team !== undefined) {
      where.push('s.owner_team = ?');
      params.push(q.team);
    }
    if (q.service_id !== undefined) {
      where.push('i.service_id = ?');
      params.push(q.service_id);
    }
    const includeLoadtest = q.include_loadtest === true;
    if (!includeLoadtest) where.push(NOT_LOADTEST('s.name'));
    if (q.severity !== undefined) {
      const severities = [...new Set(q.severity)];
      where.push(`i.severity IN (${severities.map(() => '?').join(',')})`);
      params.push(...severities);
    }
    if (q.status !== undefined) {
      const statuses = [...new Set(q.status)];
      where.push(`i.status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
    if (q.tag !== undefined) {
      const tags = [...new Set(q.tag)];
      where.push(`i.id IN (SELECT incident_id FROM incident_tags WHERE tag IN (${tags.map(() => '?').join(',')}))`);
      params.push(...tags);
    }
    const rows = db
      .prepare(
        `SELECT i.id, i.service_id, s.name AS service_name, s.owner_team, i.title, i.severity, i.status,
                i.created_at, i.acknowledged_at, i.resolved_at, i.responder, i.owner_name, i.owner_email
         FROM incidents i
         JOIN services s ON s.id = i.service_id
         WHERE ${where.join(' AND ')}
         ORDER BY i.created_at, i.id`,
      )
      .all(...params) as CsvRow[];
    const cells = rows.map((r) =>
      INCIDENT_CSV_COLUMNS.map((col) => (r[col] === null ? null : String(r[col]))),
    );
    const csv = toCsv(INCIDENT_CSV_COLUMNS, cells, INCIDENT_CSV_TEXT_COLUMNS);
    console.log(
      `reports.incidents_csv count=${rows.length} from=${fromIso} to=${toIso} team=${q.team ?? '-'} service_id=${q.service_id ?? '-'} severity=${q.severity?.join('|') ?? '-'} include_loadtest=${includeLoadtest} status=${q.status?.join('|') ?? '-'} tag=${q.tag?.join('|') ?? '-'} ms=${Math.round(performance.now() - startedAt)}`,
    );
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="incidents-${fromIso.slice(0, 10)}_${toIso.slice(0, 10)}.csv"`,
    });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/reports/incidents.csv', reportsIncidentsCsvRoutes(d.db));
};
