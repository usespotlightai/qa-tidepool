import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { EVENT_TYPES } from '../webhook-subscriptions.js';
import { timestamp } from '../domain/timestamp.js';
import { offsetQuerySchema, parseId, rejectRepeatedQuery, validateQuery } from '../validation.js';
import { etagMatches, weakEtag } from '../etag.js';
import { corpSameOrigin, echoRequestId, frameDeny, noSniff, noStore, referrerPolicy, varyAcceptEncoding } from '../http.js';
import { isLeased, type AttemptRow } from '../webhook-delivery.js';
import type { DeliveryRow, EventRow } from '../webhook-events.js';
import type { RegisterFn } from './deps.js';

const listQuery = z.strictObject({
  status: z.enum(['pending', 'succeeded', 'failed']).optional(),
  event_type: z.enum([...EVENT_TYPES, 'webhook.ping']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  order: z.enum(['asc', 'desc']).default('desc'),
  before: z.coerce.number().int().positive().optional(),
  offset: offsetQuerySchema.optional(),
  // Inclusive, ISO-8601 with an offset (encode `+` as %2B in a query string).
  since: timestamp('since').optional(),
  // Inclusive upper bound, same format as `since`; before `since` is a 400.
  until: timestamp('until').optional(),
}).refine((q) => q.since === undefined || q.until === undefined || Date.parse(q.until) >= Date.parse(q.since), {
  message: 'until must not be before since',
  path: ['until'],
});

type ListRow = DeliveryRow & { event_type: EventRow['type']; event_created_at: string };

const DELIVERY_COLUMNS =
  'd.id, d.event_id, d.subscription_id, d.status, d.attempt_count, d.next_attempt_at, d.created_at, d.updated_at, e.type AS event_type, e.created_at AS event_created_at';
const FROM = 'FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.event_id';

function serialize(row: ListRow, attempts: AttemptRow[]) {
  return {
    id: row.id,
    event_id: row.event_id,
    subscription_id: row.subscription_id,
    status: row.status,
    attempt_count: row.attempt_count,
    next_attempt_at: row.next_attempt_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    event: { id: row.event_id, type: row.event_type, created_at: row.event_created_at },
    attempts: attempts.map((a) => ({
      id: a.id,
      attempt: a.attempt,
      started_at: a.started_at,
      duration_ms: a.duration_ms,
      status_code: a.status_code,
      error: a.error,
      succeeded: a.succeeded === 1,
    })),
  };
}

export function webhookDeliveriesRoutes(
  db: Db,
  now: () => Date,
  opts: { timeoutMs?: number } = {},
): Hono {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const app = new Hono();

  const subscription = (raw: string): { id: number; paused: number } | undefined => {
    const id = parseId(raw);
    if (id === undefined) return undefined;
    return db.prepare('SELECT id, paused FROM webhook_subscriptions WHERE id = ?').get(id) as
      | { id: number; paused: number }
      | undefined;
  };
  const webhookNotFound = (raw: string) => ({ error: `webhook ${raw} not found` });
  const deliveryNotFound = (raw: string) => ({ error: `delivery ${raw} not found` });

  const attemptsFor = (ids: number[]): Map<number, AttemptRow[]> => {
    const byDelivery = new Map<number, AttemptRow[]>();
    if (ids.length === 0) return byDelivery;
    const rows = db
      .prepare(
        `SELECT id, delivery_id, attempt, started_at, duration_ms, status_code, error, succeeded
         FROM webhook_attempts WHERE delivery_id IN (${ids.map(() => '?').join(',')})
         ORDER BY delivery_id, attempt`,
      )
      .all(...ids) as AttemptRow[];
    for (const r of rows) {
      const list = byDelivery.get(r.delivery_id) ?? [];
      list.push(r);
      byDelivery.set(r.delivery_id, list);
    }
    return byDelivery;
  };

  const findDelivery = (subId: number, rawDelivery: string): ListRow | undefined => {
    const id = parseId(rawDelivery);
    if (id === undefined) return undefined;
    return db
      .prepare(`SELECT ${DELIVERY_COLUMNS} ${FROM} WHERE d.id = ? AND d.subscription_id = ?`)
      .get(id, subId) as ListRow | undefined;
  };

  app.get('/:id/deliveries', noStore, noSniff, frameDeny, referrerPolicy, corpSameOrigin, varyAcceptEncoding, echoRequestId, rejectRepeatedQuery('webhook.deliveries_rejected'), validateQuery(listQuery), (c) => {
    const startedAt = performance.now();
    const sub = subscription(c.req.param('id'));
    if (!sub) return c.json(webhookNotFound(c.req.param('id')), 404);
    const q = c.req.valid('query');
    const where = ['d.subscription_id = ?'];
    const args: (string | number)[] = [sub.id];
    if (q.status !== undefined) {
      where.push('d.status = ?');
      args.push(q.status);
    }
    if (q.event_type !== undefined) {
      where.push('e.type = ?');
      args.push(q.event_type);
    }
    // created_at is stored in toISOString form, so normalise for a chronological text comparison.
    const sinceIso = q.since === undefined ? undefined : new Date(q.since).toISOString();
    if (sinceIso !== undefined) {
      where.push('d.created_at >= ?');
      args.push(sinceIso);
    }
    const untilIso = q.until === undefined ? undefined : new Date(q.until).toISOString();
    if (untilIso !== undefined) {
      where.push('d.created_at <= ?');
      args.push(untilIso);
    }
    const total = (
      db.prepare(`SELECT COUNT(*) AS n ${FROM} WHERE ${where.join(' AND ')}`).get(...args) as { n: number }
    ).n;
    if (q.before !== undefined) {
      where.push('d.id < ?');
      args.push(q.before);
    }
    const offsetLog = q.offset === undefined ? '' : ` offset=${q.offset}`;
    const rows = db
      .prepare(`SELECT ${DELIVERY_COLUMNS} ${FROM} WHERE ${where.join(' AND ')} ORDER BY d.id ${q.order === 'asc' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`)
      .all(...args, q.limit, q.offset ?? 0) as ListRow[];
    if (sinceIso !== undefined || untilIso !== undefined || q.offset !== undefined) {
      console.log(`webhook.deliveries_listed webhook_id=${sub.id}${sinceIso === undefined ? '' : ` since=${sinceIso}`}${untilIso === undefined ? '' : ` until=${untilIso}`}${offsetLog} returned=${rows.length} total=${total}`);
    }
    const attempts = attemptsFor(rows.map((r) => r.id));
    const body = JSON.stringify(rows.map((r) => serialize(r, attempts.get(r.id) ?? [])));
    const etag = weakEtag(body);
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.info(`webhook.deliveries_not_modified webhook_id=${sub.id}${offsetLog} returned=${rows.length} total=${total}`);
      return c.body(null, 304, { ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
    }
    console.info(`webhook.deliveries_list webhook_id=${sub.id} count=${rows.length} total=${total} ms=${Math.round(performance.now() - startedAt)}`);
    return c.body(body, 200, { 'Content-Type': 'application/json', ETag: etag, 'X-Total-Count': String(total), 'Content-Language': 'en' });
  });

  app.get('/:id/deliveries/:deliveryId', noStore, (c) => {
    const sub = subscription(c.req.param('id'));
    if (!sub) return c.json(webhookNotFound(c.req.param('id')), 404);
    const row = findDelivery(sub.id, c.req.param('deliveryId'));
    if (!row) return c.json(deliveryNotFound(c.req.param('deliveryId')), 404);
    const stored = db.prepare('SELECT payload FROM webhook_events WHERE id = ?').get(row.event_id) as
      | { payload: string }
      | undefined;
    let payload: unknown = stored?.payload ?? null;
    if (stored !== undefined) {
      try {
        payload = JSON.parse(stored.payload);
      } catch {
        console.warn(`webhook.delivery_payload_unparsable webhook_id=${sub.id} delivery_id=${row.id} event_id=${row.event_id}`);
      }
    }
    const body = serialize(row, attemptsFor([row.id]).get(row.id) ?? []);
    console.info(`webhook.delivery_fetched webhook_id=${sub.id} delivery_id=${row.id} event_id=${row.event_id}`);
    return c.json({ ...body, event: { ...body.event, payload } });
  });

  app.post('/:id/deliveries/:deliveryId/redeliver', (c) => {
    const sub = subscription(c.req.param('id'));
    if (!sub) return c.json(webhookNotFound(c.req.param('id')), 404);
    const old = findDelivery(sub.id, c.req.param('deliveryId'));
    if (!old) return c.json(deliveryNotFound(c.req.param('deliveryId')), 404);
    if (sub.paused === 1) return c.json({ error: `webhook ${sub.id} is paused` }, 409);
    const ts = now().toISOString();
    // One transaction: pick the oldest pending delivery for this event+subscription and either take
    // it over or insert a new row. A pending row that carries a worker lease is mid-send: re-arming it
    // would let the next tick send it twice (and the send's result write would overwrite the change),
    // so it is returned untouched; the running attempt already delivers the event.
    const result = db.transaction(() => {
      const pending = db
        .prepare(
          `SELECT d.id FROM webhook_deliveries d
           WHERE d.event_id = ? AND d.subscription_id = ? AND d.status = 'pending'
           ORDER BY d.id LIMIT 1`,
        )
        .get(old.event_id, sub.id) as { id: number } | undefined;
      if (!pending) {
        const info = db
          .prepare(
            `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
             VALUES (?, ?, 'pending', 0, ?, ?, ?)`,
          )
          .run(old.event_id, sub.id, ts, ts, ts);
        return { id: Number(info.lastInsertRowid), takenOver: false, inFlight: false };
      }
      const cur = findDelivery(sub.id, String(pending.id)) as ListRow;
      if (isLeased(cur, timeoutMs)) return { id: cur.id, takenOver: true, inFlight: true };
      db.prepare(
        `UPDATE webhook_deliveries SET next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
      ).run(ts, ts, cur.id);
      return { id: cur.id, takenOver: true, inFlight: false };
    })();
    const row = findDelivery(sub.id, String(result.id)) as ListRow;
    console.log(
      JSON.stringify({
        event: 'webhook.redelivered',
        id: row.id,
        source_delivery_id: old.id,
        subscription_id: sub.id,
        taken_over: result.takenOver,
        ...(result.inFlight ? { in_flight: true } : {}),
      }),
    );
    return c.json(serialize(row, attemptsFor([row.id]).get(row.id) ?? []), result.takenOver ? 200 : 201);
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/webhooks', webhookDeliveriesRoutes(d.db, d.now, { timeoutMs: d.webhookTimeoutMs }));
};
