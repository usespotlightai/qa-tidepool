import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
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
import { sendDeliveryNow } from '../webhook-delivery.js';

const PING_TIMEOUT_MS = 10_000;

const COLUMNS =
  'id, url, secret, event_types, service_id, paused, description, created_at, updated_at';
const idSchema = z.object({ id: z.coerce.number().int().positive() });

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

export function webhooksRoutes(db: Db, now: () => Date, fetchFn: typeof fetch): Hono {
  const app = new Hono();

  const find = (id: number): SubscriptionRow | undefined =>
    db.prepare(`SELECT ${COLUMNS} FROM webhook_subscriptions WHERE id = ?`).get(id) as
      | SubscriptionRow
      | undefined;
  const findParam = (raw: string): SubscriptionRow | undefined => {
    const p = idSchema.safeParse({ id: raw });
    return p.success ? find(p.data.id) : undefined;
  };
  const notFound = (raw: string) => ({ error: `webhook ${raw} not found` });
  const serviceExists = (id: number): boolean =>
    db.prepare('SELECT 1 FROM services WHERE id = ?').get(id) !== undefined;
  const unknownService = (id: number) => ({
    error: 'invalid request',
    issues: [{ code: 'custom', path: ['service_id'], message: `service ${id} not found` }],
  });
  const log = (event: string, row: SubscriptionRow) =>
    console.log(JSON.stringify({ event, id: row.id, service_id: row.service_id }));

  app.post('/', zValidator('json', createSchema, onInvalid), (c) => {
    const body = c.req.valid('json');
    if (body.service_id !== null && !serviceExists(body.service_id)) {
      return c.json(unknownService(body.service_id), 400);
    }
    const secret = body.secret ?? generateSecret();
    const ts = now().toISOString();
    const info = db
      .prepare(
        'INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(body.url, secret, JSON.stringify(body.event_types), body.service_id, body.paused ? 1 : 0, body.description, ts, ts);
    const row = find(Number(info.lastInsertRowid)) as SubscriptionRow;
    log('webhook.created', row);
    return c.json({ ...toApi(row), secret }, 201);
  });

  app.get('/', zValidator('query', listQuery, onInvalid), (c) => {
    const q = c.req.valid('query');
    const where: string[] = [];
    const args: number[] = [];
    if (q.service_id !== undefined) {
      where.push('service_id = ?');
      args.push(q.service_id);
    }
    if (q.paused !== undefined) {
      where.push('paused = ?');
      args.push(q.paused ? 1 : 0);
    }
    const sql = `SELECT ${COLUMNS} FROM webhook_subscriptions${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id`;
    return c.json((db.prepare(sql).all(...args) as SubscriptionRow[]).map(toApi));
  });

  app.get('/:id', (c) => {
    const row = findParam(c.req.param('id'));
    return row ? c.json(toApi(row)) : c.json(notFound(c.req.param('id')), 404);
  });

  app.patch('/:id', zValidator('json', patchSchema, onInvalid), (c) => {
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    const body = c.req.valid('json');
    if (body.service_id !== undefined && body.service_id !== null && !serviceExists(body.service_id)) {
      return c.json(unknownService(body.service_id), 400);
    }
    const secret = body.secret ?? row.secret;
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
    return c.json(body.secret !== undefined ? { ...toApi(updated), secret } : toApi(updated));
  });

  app.delete('/:id', (c) => {
    const row = findParam(c.req.param('id'));
    if (!row) return c.json(notFound(c.req.param('id')), 404);
    db.prepare('DELETE FROM webhook_subscriptions WHERE id = ?').run(row.id);
    log('webhook.deleted', row);
    return c.body(null, 204);
  });

  const setPaused = (paused: boolean) => (c: import('hono').Context) => {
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
      fetch: fetchFn,
      timeoutMs: PING_TIMEOUT_MS,
      maxAttempts: 1,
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
