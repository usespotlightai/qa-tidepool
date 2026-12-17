import { Hono } from 'hono';
import { etag, RETAINED_304_HEADERS } from 'hono/etag';
import { z } from 'zod';
import type { Db } from '../db.js';
import { echoRequestId, noSniff, noStore, varyAcceptEncoding } from '../http.js';
import { PUBLIC_UPDATE_STATUSES, addPublicUpdate, countPublicUpdates, listPublicUpdates } from '../public-updates.js';
import { timestamp } from '../domain/timestamp.js';
import { invalidRequest, offsetQuerySchema, parseId, parseJson, requireJson } from '../validation.js';
import type { RegisterFn } from './deps.js';

const updateSchema = z.strictObject({
  status: z.enum(PUBLIC_UPDATE_STATUSES),
  message: z.string().trim().min(1).max(280),
});

// Strict, so any unknown key is rejected and named. A repeated key arrives as an array and fails the enum.
// Digits only: z.coerce alone would accept " 5" or "1e1".
const LIMIT_MSG = 'limit must be an integer between 1 and 100';
const listQuerySchema = z.strictObject({
  limit: z
    .string({ message: LIMIT_MSG })
    .regex(/^\d+$/, LIMIT_MSG)
    .transform(Number)
    .pipe(z.number().int(LIMIT_MSG).min(1, LIMIT_MSG).max(100, LIMIT_MSG))
    .optional(),
  order: z.enum(['asc', 'desc']).optional(),
  since: timestamp('since').optional(),
  offset: offsetQuerySchema.optional(),
});

type Vars = { order: 'asc' | 'desc'; limit: number | undefined; since: string | undefined; offset: number | undefined; count?: number };

export function publicUpdatesRoutes(db: Db, now: () => Date): Hono<{ Variables: Vars }> {
  const app = new Hono<{ Variables: Vars }>();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const id = parseId(param['id']);
    if (id === undefined) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(id);
    return row ? id : undefined;
  };

  app.post('/:id/public-updates', async (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const unsupported = requireJson(c);
    if (unsupported) return unsupported;
    const parsed = await parseJson(c, updateSchema);
    if (!parsed.ok) return parsed.response;
    const row = addPublicUpdate(db, id, parsed.data.status, parsed.data.message, now());
    console.log(JSON.stringify({ event: 'public_update_created', incident_id: id, status: row.status }));
    // An update has no URL of its own, so Location names the list it joined.
    c.header('Location', `/incidents/${id}/public-updates`);
    return c.json(row, 201);
  });

  // Weak ETag over the body; a matching If-None-Match gets a bodiless 304. Unknown
  // incidents 404 before the etag middleware so an error body never gets an ETag.
  app.get(
    '/:id/public-updates',
    noStore,
    noSniff,
    varyAcceptEncoding,
    echoRequestId,
    async (c, next) => {
      const id = incidentId(c.req.param());
      if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
      // 404 wins over a bad query, so the query is checked here, not by validator middleware.
      const query = Object.fromEntries(
        Object.entries(c.req.queries()).map(([k, v]) => [k, v.length === 1 ? v[0] : v]),
      );
      const parsed = listQuerySchema.safeParse(query);
      if (!parsed.success) {
        console.log(`incident.public_updates_rejected incident_id=${id} reason=invalid_query`);
        return invalidRequest(c, parsed.error.issues);
      }
      c.set('order', parsed.data.order ?? 'desc');
      c.set('limit', parsed.data.limit);
      c.set('since', parsed.data.since === undefined ? undefined : new Date(parsed.data.since).toISOString());
      c.set('offset', parsed.data.offset);
      await next();
      if (c.res.status === 200) {
        const count = c.get('count');
        if (count !== undefined) {
          console.info(`incident.public_updates_list incident_id=${id} count=${count}`);
        }
      }
      if (c.res.status === 304) {
        // etag replaces the response with a bare 304 that drops headers set earlier.
        c.header('X-Content-Type-Options', 'nosniff');
        c.header('Content-Language', 'en');
        const reqId = c.req.header('x-request-id');
        if (reqId !== undefined && /^[\x20-\x7e]{1,128}$/.test(reqId)) c.header('X-Request-Id', reqId);
        console.log(JSON.stringify({ event: 'public_updates_not_modified', incident_id: id }));
      }
    },
    etag({ weak: true, retainedHeaders: [...RETAINED_304_HEADERS, 'x-content-type-options', 'x-request-id'] }),
    (c) => {
      const id = incidentId(c.req.param());
      if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
      const limit = c.get('limit');
      const since = c.get('since');
      const offset = c.get('offset');
      const rows = listPublicUpdates(db, id, c.get('order'), limit, since, offset);
      if (limit !== undefined || since !== undefined || offset !== undefined) {
        console.log(
          `incident.public_updates_listed incident_id=${id} limit=${limit ?? '-'} since=${since ?? '-'} offset=${offset ?? '-'} returned=${rows.length}`,
        );
      }
      c.set('count', rows.length);
      // The total before any limit or offset (but after since), so it cannot come from rows.length.
      const total = limit === undefined && since === undefined && offset === undefined ? rows.length : countPublicUpdates(db, id, since);
      c.header('X-Total-Count', String(total));
      c.header('Content-Language', 'en');
      return c.json(rows);
    },
  );

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', publicUpdatesRoutes(d.db, d.now));
};
