import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { ActionItemListRow, ActionItemRow, Db } from '../db.js';
import { isOverdue } from '../domain/action-items.js';
import { isValidIsoDate } from '../domain/oncall.js';
import { onInvalid, TITLE_LIMIT } from './incidents.js';

const idSchema = z.object({ id: z.coerce.number().int().positive() });

const fields = {
  title: z.string().trim().min(1).max(TITLE_LIMIT),
  owner_email: z.string().trim().email(),
  due_date: z.string().refine(isValidIsoDate, { message: 'due_date must be a valid YYYY-MM-DD date' }),
};

const createSchema = z.strictObject(fields);

const patchSchema = z
  .strictObject({ ...fields, status: z.enum(['open', 'done']) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });

const listQuerySchema = z.object({
  overdue: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  status: z.enum(['open', 'done']).optional(),
  owner: z.string().trim().min(1).optional(),
  service_id: z.coerce.number().int().positive().optional(),
});

export const listActionItems = (db: Db, postmortemId: number): ActionItemRow[] =>
  db
    .prepare('SELECT * FROM action_items WHERE postmortem_id = ? ORDER BY due_date, id')
    .all(postmortemId) as ActionItemRow[];

export function actionItemsRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const postmortemExists = (id: number) => db.prepare('SELECT id FROM postmortems WHERE id = ?').get(id) !== undefined;
  const findItem = (id: number) =>
    db.prepare('SELECT * FROM action_items WHERE id = ?').get(id) as ActionItemRow | undefined;

  app.get('/action-items', zValidator('query', listQuerySchema, onInvalid), (c) => {
    const q = c.req.valid('query');
    const today = now().toISOString().slice(0, 10);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (q.overdue === true) {
      where.push("ai.status = 'open' AND ai.due_date < ?");
      params.push(today);
    }
    if (q.status !== undefined) {
      where.push('ai.status = ?');
      params.push(q.status);
    }
    if (q.owner !== undefined) {
      where.push('LOWER(ai.owner_email) = LOWER(?)');
      params.push(q.owner);
    }
    if (q.service_id !== undefined) {
      where.push('i.service_id = ?');
      params.push(q.service_id);
    }
    const rows = db
      .prepare(
        `SELECT ai.*, pm.incident_id AS incident_id, i.service_id AS service_id, s.name AS service_name
         FROM action_items ai
         JOIN postmortems pm ON pm.id = ai.postmortem_id
         JOIN incidents i ON i.id = pm.incident_id
         JOIN services s ON s.id = i.service_id
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY ai.due_date, ai.id`,
      )
      .all(...params) as Omit<ActionItemListRow, 'overdue'>[];
    const items: ActionItemListRow[] = rows.map((r) => ({ ...r, overdue: isOverdue(r, today) }));
    const result = q.overdue === false ? items.filter((r) => !r.overdue) : items;
    console.log(
      `action_items.listed count=${result.length} overdue=${q.overdue ?? '-'} status=${q.status ?? '-'} service_id=${q.service_id ?? '-'}`,
    );
    return c.json(result);
  });

  app.post('/postmortems/:id/action-items', async (c) => {
    const parsedId = idSchema.safeParse(c.req.param());
    if (!parsedId.success || !postmortemExists(parsedId.data.id)) {
      return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    }
    const raw: unknown = await c.req.json().catch(() => undefined);
    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'invalid request', issues: parsed.error.issues }, 400);
    const v = parsed.data;
    const at = now().toISOString();
    const info = db
      .prepare(
        'INSERT INTO action_items (postmortem_id, title, owner_email, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(parsedId.data.id, v.title, v.owner_email, v.due_date, at, at);
    const row = findItem(Number(info.lastInsertRowid)) as ActionItemRow;
    console.log(`action_item.created postmortem_id=${row.postmortem_id} action_item_id=${row.id}`);
    return c.json(row, 201);
  });

  app.get('/postmortems/:id/action-items', (c) => {
    const parsedId = idSchema.safeParse(c.req.param());
    if (!parsedId.success || !postmortemExists(parsedId.data.id)) {
      return c.json({ error: `postmortem ${c.req.param('id')} not found` }, 404);
    }
    return c.json(listActionItems(db, parsedId.data.id));
  });

  app.patch('/action-items/:id', async (c) => {
    const parsedId = idSchema.safeParse(c.req.param());
    const row = parsedId.success ? findItem(parsedId.data.id) : undefined;
    if (!row) return c.json({ error: `action item ${c.req.param('id')} not found` }, 404);
    const raw: unknown = await c.req.json().catch(() => undefined);
    const parsed = patchSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'invalid request', issues: parsed.error.issues }, 400);
    const v = parsed.data;
    const at = now().toISOString();
    const status = v.status ?? row.status;
    const completedAt = status === 'open' ? null : row.status === 'done' ? row.completed_at : at;
    db.prepare(
      'UPDATE action_items SET title = ?, owner_email = ?, due_date = ?, status = ?, completed_at = ?, updated_at = ? WHERE id = ?',
    ).run(
      v.title ?? row.title,
      v.owner_email ?? row.owner_email,
      v.due_date ?? row.due_date,
      status,
      completedAt,
      at,
      row.id,
    );
    console.log(
      `action_item.updated postmortem_id=${row.postmortem_id} action_item_id=${row.id} status=${status}`,
    );
    return c.json(findItem(row.id) as ActionItemRow);
  });

  app.delete('/action-items/:id', (c) => {
    const parsedId = idSchema.safeParse(c.req.param());
    const row = parsedId.success ? findItem(parsedId.data.id) : undefined;
    if (!row) return c.json({ error: `action item ${c.req.param('id')} not found` }, 404);
    db.prepare('DELETE FROM action_items WHERE id = ?').run(row.id);
    console.log(`action_item.deleted postmortem_id=${row.postmortem_id} action_item_id=${row.id}`);
    return c.body(null, 204);
  });

  return app;
}
