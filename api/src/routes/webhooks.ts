import { Hono, type Context } from 'hono';
import type { Db } from '../db.js';
import {
  createSchema,
  generateSecret,
  listQuery,
  patchSchema,
  toApi,
  type SubscriptionRow,
} from '../webhook-subscriptions.js';
import { pingEventData, recordEvent } from '../webhook-events.js';
import type { Resolver } from '../webhook-url-guard.js';
import { sendDeliveryNow } from '../webhook-delivery.js';
import type { SecretBox } from '../webhook-secrets.js';
import { invalidRequest, parseId, validateJson, validateQuery } from '../validation.js';
import { noSniff, noStore } from '../http.js';
import type { RegisterFn } from './deps.js';

const PING_TIMEOUT_MS = 10_000;

const COLUMNS =
  'id, url, secret, event_types, service_id, paused, description, created_at, updated_at';

export function webhooksRoutes(db: Db, now: () => Date, fetchFn: typeof fetch, secrets: SecretBox, resolve?: Resolver): Hono {
  const app = new Hono();

  const find = (id: number): SubscriptionRow | undefined =>
    db.prepare(`SELECT ${COLUMNS} FROM webhook_subscriptions WHERE id = ?`).get(id) as
      | SubscriptionRow
      | undefined;
  const findParam = (raw: string): SubscriptionRow | undefined => {
    const id = parseId(raw);
    return id === undefined ? undefined : find(id);
  };
  const notFound = (raw: string) => ({ error: `webhook ${raw} not found` });
  const serviceExists = (id: number): boolean =>
    db.prepare('SELECT 1 FROM services WHERE id = ?').get(id) !== undefined;
  const unknownService = (c: Context, id: number) =>
    invalidRequest(c, [{ code: 'custom', path: ['service_id'], message: `service ${id} not found` }]);
  const findDuplicate = (url: string, serviceId: number | null, excludeId: number): number | undefined =>
    (
      db
        .prepare('SELECT id FROM webhook_subscriptions WHERE url = ? AND service_id IS ? AND id <> ? ORDER BY id LIMIT 1')
        .get(url, serviceId, excludeId) as { id: number } | undefined
    )?.id;
  const conflict = (c: Context, op: 'create' | 'update', serviceId: number | null, id: number) => {
    console.log(JSON.stringify({ event: 'webhook.conflict', op, service_id: serviceId }));
    return c.json({ error: 'subscription already exists', id }, 409);
  };
  const log = (event: string, row: SubscriptionRow) =>
    console.log(JSON.stringify({ event, id: row.id, service_id: row.service_id }));

  app.post('/', validateJson(createSchema), (c) => {
    const body = c.get('body');
    if (body.service_id !== null && !serviceExists(body.service_id)) {
      return unknownService(c, body.service_id);
    }
    const dup = findDuplicate(body.url, body.service_id, -1);
    if (dup !== undefined) return conflict(c, 'create', body.service_id, dup);
    const secret = body.secret ?? generateSecret();
    const ts = now().toISOString();
    const info = db
      .prepare(
        'INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(body.url, secrets.encrypt(secret), JSON.stringify(body.event_types), body.service_id, body.paused ? 1 : 0, body.description, ts, ts);
    const row = find(Number(info.lastInsertRowid)) as SubscriptionRow;
    log('webhook.created', row);
    c.header('Location', `/webhooks/${row.id}`);
    return c.json({ ...toApi(row), secret }, 201);
  });

  app.get('/', noStore, noSniff, validateQuery(listQuery), (c) => {
    const q = c.req.valid('query');
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.service_id !== undefined) {
      where.push('service_id = ?');
      args.push(q.service_id);
    }
    if (q.paused !== undefined) {
      where.push('paused = ?');
      args.push(q.paused ? 1 : 0);
    }
    if (q.event_type !== undefined) {
      where.push('EXISTS (SELECT 1 FROM json_each(event_types) WHERE value = ?)');
      args.push(q.event_type);
    }
    if (q.q !== undefined) {
      where.push('instr(LOWER(description), LOWER(?)) > 0');
      args.push(q.q);
    }
    const sql = `SELECT ${COLUMNS} FROM webhook_subscriptions${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id`;
    const rows = db.prepare(sql).all(...args) as SubscriptionRow[];
    const fields: Record<string, unknown> = { event: 'webhooks.listed', count: rows.length };
    if (q.service_id !== undefined) fields.service_id = q.service_id;
    if (q.paused !== undefined) fields.paused = q.paused;
    if (q.event_type !== undefined) fields.event_type = q.event_type;
    console.log(JSON.stringify(fields));
    return c.json(rows.map(toApi), 200, { 'X-Total-Count': String(rows.length) });
  });

  app.get('/:id', noStore, noSniff, (c) => {
    const row = findParam(c.req.param('id'));
    return row ? c.json(toApi(row)) : c.json(notFound(c.req.param('id')), 404);
  });

  app.patch('/:id', validateJson(patchSchema), (c) => {
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    const body = c.get('body');
    if (body.service_id !== undefined && body.service_id !== null && !serviceExists(body.service_id)) {
      return unknownService(c, body.service_id);
    }
    if (body.url !== undefined || body.service_id !== undefined) {
      const serviceId = body.service_id !== undefined ? body.service_id : row.service_id;
      const dup = findDuplicate(body.url ?? row.url, serviceId, row.id);
      if (dup !== undefined) return conflict(c, 'update', serviceId, dup);
    }
    const secret = body.secret !== undefined ? secrets.encrypt(body.secret) : row.secret;
    db.prepare(
      'UPDATE webhook_subscriptions SET url = ?, secret = ?, event_types = ?, service_id = ?, paused = ?, description = ?, updated_at = ? WHERE id = ?',
    ).run(
      body.url ?? row.url,
      secret,
      body.event_types ? JSON.stringify(body.event_types) : row.event_types,
      body.service_id !== undefined ? body.service_id : row.service_id,
      body.paused !== undefined ? (body.paused ? 1 : 0) : row.paused,
      body.description ?? row.description,
      now().toISOString(),
      row.id,
    );
    const updated = find(row.id) as SubscriptionRow;
    log(body.secret !== undefined ? 'webhook.secret_rotated' : 'webhook.updated', updated);
    return c.json(body.secret !== undefined ? { ...toApi(updated), secret: body.secret } : toApi(updated));
  });

  app.delete('/:id', (c) => {
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    db.prepare('DELETE FROM webhook_subscriptions WHERE id = ?').run(row.id);
    log('webhook.deleted', row);
    return c.body(null, 204);
  });

  const setPaused = (paused: boolean) => (c: Context) => {
    const row = findParam(c.req.param('id') ?? '');
    if (!row) return c.json(notFound(c.req.param('id') ?? ''), 404);
    if ((row.paused === 1) === paused) return c.json(toApi(row));
    db.prepare('UPDATE webhook_subscriptions SET paused = ?, updated_at = ? WHERE id = ?').run(
      paused ? 1 : 0,
      now().toISOString(),
      row.id,
    );
    const updated = find(row.id) as SubscriptionRow;
    log(paused ? 'webhook.paused' : 'webhook.resumed', updated);
    return c.json(toApi(updated));
  };
  app.post('/:id/pause', setPaused(true));
  app.post('/:id/resume', setPaused(false));

  // Test ping: one delivery for this subscription only, sent once inline (even when paused).
  app.post('/:id/ping', async (c) => {
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    const at = now().toISOString();
    const deliveryId = db.transaction(() => {
      const { event } = recordEvent(
        db,
        { type: 'webhook.ping', service_id: null, data: pingEventData(row.id) },
        now(),
      );
      return Number(
        db
          .prepare(
            `INSERT INTO webhook_deliveries (event_id, subscription_id, status, attempt_count, next_attempt_at, created_at, updated_at)
             VALUES (?, ?, 'pending', 0, ?, ?, ?)`,
          )
          .run(event.id, row.id, at, at, at).lastInsertRowid,
      );
    })();
    const result = await sendDeliveryNow(db, deliveryId, {
      now,
      secrets,
      fetch: fetchFn,
      timeoutMs: PING_TIMEOUT_MS,
      maxAttempts: 1,
      resolve,
    });
    if (!result) return c.json({ error: 'ping delivery could not be sent' }, 500);
    console.log(
      JSON.stringify({
        event: 'webhook.ping',
        id: row.id,
        delivery_id: deliveryId,
        succeeded: result.attempt.succeeded === 1,
        status_code: result.attempt.status_code,
      }),
    );
    return c.json({ delivery: result.delivery, attempt: result.attempt });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/webhooks', webhooksRoutes(d.db, d.now, d.webhookFetch, d.secrets, d.webhookResolve));
};
