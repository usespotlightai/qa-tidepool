import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db, ServiceRow } from '../db.js';
import { statusSchema } from '../domain/types.js';

const createSchema = z.object({
  name: z.string().trim().min(1),
  owner_team: z.string().trim().min(1),
});

const patchSchema = createSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field required' });

const idSchema = z.object({ id: z.coerce.number().int().positive() });

const incidentsQuerySchema = z.object({ status: statusSchema.optional() });

const INCIDENT_COLUMNS =
  'id, service_id, title, severity, status, created_at, acknowledged_at, resolved_at, assignee';

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

export function servicesRoutes(db: Db): Hono {
  const app = new Hono();

  const find = (id: number): ServiceRow | undefined =>
    db.prepare('SELECT id, name, owner_team FROM services WHERE id = ?').get(id) as
      | ServiceRow
      | undefined;

  app.post('/', zValidator('json', createSchema, onInvalid), (c) => {
    const { name, owner_team } = c.req.valid('json');
    const info = db
      .prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)')
      .run(name, owner_team);
    return c.json(find(Number(info.lastInsertRowid)), 201);
  });

  app.get('/', (c) => {
    const rows = db.prepare('SELECT id, name, owner_team FROM services ORDER BY id').all();
    return c.json(rows);
  });

  // A non-numeric id never matches a service, so it is a plain 404.
  app.get('/:id', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const row = parsed.success ? find(parsed.data.id) : undefined;
    return row ? c.json(row) : c.json({ error: 'not found' }, 404);
  });

  app.get('/:id/incidents', zValidator('query', incidentsQuerySchema, onInvalid), (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: 'not found' }, 404);
    const { status } = c.req.valid('query');
    const where = status === undefined ? 'service_id = ?' : 'service_id = ? AND status = ?';
    const params = status === undefined ? [existing.id] : [existing.id, status];
    const rows = db
      .prepare(
        `SELECT ${INCIDENT_COLUMNS} FROM incidents WHERE ${where} ORDER BY created_at DESC, id DESC`,
      )
      .all(...params);
    return c.json(rows);
  });

  app.patch('/:id', zValidator('json', patchSchema, onInvalid), (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: 'not found' }, 404);
    const body = c.req.valid('json');
    const name = body.name ?? existing.name;
    const owner_team = body.owner_team ?? existing.owner_team;
    db.prepare('UPDATE services SET name = ?, owner_team = ? WHERE id = ?').run(
      name,
      owner_team,
      existing.id,
    );
    return c.json(find(existing.id));
  });

  app.delete('/:id', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: 'not found' }, 404);
    const referenced = db.prepare('SELECT 1 FROM incidents WHERE service_id = ? LIMIT 1').get(existing.id);
    if (referenced) return c.json({ error: 'service has incidents' }, 409);
    db.prepare('DELETE FROM services WHERE id = ?').run(existing.id);
    return c.body(null, 204);
  });

  return app;
}
