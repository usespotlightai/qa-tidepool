import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db } from '../db.js';
import { INCIDENT_CSV_COLUMNS, INCIDENT_CSV_TEXT_COLUMNS, toCsv } from '../domain/csv.js';

const MAX_RANGE_MS = 366 * 86_400_000;
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const timestamp = (field: string) =>
  z
    .string({ error: (i) => (i.input === undefined ? `${field} is required` : `${field} must be a string`) })
    .refine((v) => ISO_WITH_OFFSET.test(v) && !Number.isNaN(new Date(v).getTime()), {
      message: `${field} must be an ISO-8601 timestamp with an offset`,
    });

const querySchema = z.object({
  from: timestamp('from'),
  to: timestamp('to'),
  team: z.string().min(1).optional(),
  service_id: z.coerce.number().int().positive().optional(),
});

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    const first = result.error.issues[0];
    const field = first?.path.join('.') ?? 'query';
    const message = first?.message ?? 'invalid';
    return c.json(
      { error: message.startsWith(field) ? message : `${field}: ${message}`, issues: result.error.issues },
      400,
    );
  }
  return undefined;
};

type CsvRow = Record<(typeof INCIDENT_CSV_COLUMNS)[number], string | number | null>;

export function reportsIncidentsCsvRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', zValidator('query', querySchema, onInvalid), (c) => {
    const q = c.req.valid('query');
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (from.getTime() > to.getTime()) return c.json({ error: 'from must not be after to' }, 400);
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      return c.json({ error: 'range between from and to must not exceed 366 days' }, 400);
    }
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
    const rows = db
      .prepare(
        `SELECT i.id, i.service_id, s.name AS service_name, s.owner_team, i.title, i.severity, i.status,
                i.created_at, i.acknowledged_at, i.resolved_at, i.assignee, i.owner_name, i.owner_email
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
      `reports.incidents_csv count=${rows.length} from=${fromIso} to=${toIso} team=${q.team ?? '-'} service_id=${q.service_id ?? '-'}`,
    );
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="incidents-${fromIso.slice(0, 10)}_${toIso.slice(0, 10)}.csv"`,
    });
  });

  return app;
}
