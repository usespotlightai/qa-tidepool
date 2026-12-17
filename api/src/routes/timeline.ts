import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { echoRequestId, noSniff, noStore, varyAcceptEncoding } from '../http.js';
import { etagMatches, weakEtag } from '../etag.js';
import { timestamp } from '../domain/timestamp.js';
import { addTimelineEntry, countTimeline, listTimeline, TIMELINE_KINDS } from '../timeline.js';
import { actorHeader, invalidRequest, parseId, parseJson, requireJson } from '../validation.js';
import type { RegisterFn } from './deps.js';

const noteSchema = z.strictObject({
  body: z.string().trim().min(1).max(2000, 'body must be at most 2000 characters'),
  author: z.string().trim().min(1).max(100, 'author must be at most 100 characters').optional(),
});

// Strict, so any key but `limit`, `offset`, `order`, `since` and `kind` is rejected and named. Digits only: z.coerce alone would accept " 5" or "1e1".
const LIMIT_MSG = 'limit must be an integer between 1 and 100';
const OFFSET_MSG = 'offset must be an integer between 0 and 10000';
const listQuerySchema = z.strictObject({
  limit: z
    .string({ message: LIMIT_MSG })
    .regex(/^\d+$/, LIMIT_MSG)
    .transform(Number)
    .pipe(z.number().int(LIMIT_MSG).min(1, LIMIT_MSG).max(100, LIMIT_MSG))
    .optional(),
  offset: z
    .string({ message: OFFSET_MSG })
    .regex(/^\d+$/, OFFSET_MSG)
    .transform(Number)
    .pipe(z.number().int(OFFSET_MSG).min(0, OFFSET_MSG).max(10000, OFFSET_MSG))
    .optional(),
  order: z.enum(['asc', 'desc']).optional(),
  // Inclusive, ISO-8601 with an offset (encode `+` as %2B in a query string).
  since: timestamp('since').optional(),
  kind: z.enum(TIMELINE_KINDS).optional(),
});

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
    const header = actorHeader(c);
    if (!header.ok) return header.response;
    const entry = addTimelineEntry(db, id, 'note', parsed.data.body, parsed.data.author ?? header.value);
    console.info(`incident.timeline_note_added incident_id=${id} length=${parsed.data.body.length}`);
    c.header('Location', `/incidents/${id}/timeline`);
    return c.json(entry, 201);
  });

  app.get('/:id/timeline', noStore, noSniff, echoRequestId, varyAcceptEncoding, (c) => {
    const startedAt = performance.now();
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    // 404 wins over a bad query, so the query is checked here, not by validator middleware.
    // A repeated key stays an array, which the string schema rejects.
    const query = Object.fromEntries(
      Object.entries(c.req.queries()).map(([k, v]) => [k, v.length > 1 ? v : v[0]]),
    );
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) {
      const unknown = parsed.error.issues.some((i) => i.code === 'unrecognized_keys');
      console.log(
        `incident.timeline_rejected incident_id=${id} reason=${unknown ? 'unknown_query_param' : 'invalid_value'}`,
      );
      return invalidRequest(c, parsed.error.issues);
    }
    const { limit, offset, order, since, kind } = parsed.data;
    const sinceIso = since === undefined ? undefined : new Date(since).toISOString();
    const entries = listTimeline(db, id, limit, order, sinceIso, offset, kind);
    const total = countTimeline(db, id, sinceIso, kind);
    const body = JSON.stringify(entries);
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(`incident.timeline_not_modified incident_id=${id} count=${entries.length}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    if (limit !== undefined || offset !== undefined || sinceIso !== undefined || kind !== undefined) {
      console.log(
        `incident.timeline_listed incident_id=${id} limit=${limit ?? '-'} offset=${offset ?? '-'} since=${sinceIso ?? '-'} kind=${kind ?? '-'} returned=${entries.length} total=${total}`,
      );
    }
    console.info(`incident.timeline_list incident_id=${id} count=${entries.length} ms=${Math.round(performance.now() - startedAt)}`);
    return c.body(body, 200, {
      'Content-Type': 'application/json',
      ETag: etag,
      'X-Total-Count': String(total),
      'Content-Language': 'en',
    });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', timelineRoutes(d.db));
};
