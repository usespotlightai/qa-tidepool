import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { Db, ServiceRow } from '../db.js';
import { isValidIsoDate } from '../domain/oncall.js';
import { currentServiceOnCall, type ServiceRotation } from '../domain/service-oncall.js';
import { loadServiceRotation, saveServiceRotation } from '../service-rotations.js';

const SERVICE_COLUMNS = 'id, name, owner_team, priority, escalation_timeout_minutes, slo_target';

const createSchema = z.object({
  name: z.string().trim().min(1),
  owner_team: z.string().trim().min(1),
});

const patchSchema = createSchema
  .extend({
    priority: z.number().int().min(1).max(5),
    escalation_timeout_minutes: z.number().int().min(1).max(1440),
    slo_target: z.number().min(90).max(99.999),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field required' });

const idSchema = z.object({ id: z.coerce.number().int().positive() });

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

const rotationSchema = z.object({
  people: z
    .array(z.object({ name: z.string().trim().min(1), email: z.string().trim().email(),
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

type Hook = Parameters<typeof zValidator>[2];

const onInvalid: Hook = (result, c) => {
  if (!result.success) {
    return c.json({ error: 'invalid request', issues: result.error.issues }, 400);
  }
  return undefined;
};

export function servicesRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  const find = (id: number): ServiceRow | undefined =>
    db.prepare(`SELECT ${SERVICE_COLUMNS} FROM services WHERE id = ?`).get(id) as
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
    const rows = db.prepare(`SELECT ${SERVICE_COLUMNS} FROM services ORDER BY id`).all();
    return c.json(rows);
  });

  // A non-numeric id never matches a service, so it is a plain 404.
  app.get('/:id', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const row = parsed.success ? find(parsed.data.id) : undefined;
    return row ? c.json(row) : c.json({ error: `service ${c.req.param('id')} not found` }, 404);
  });

  app.patch('/:id', zValidator('json', patchSchema, onInvalid), (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const body = c.req.valid('json');
    const name = body.name ?? existing.name;
    const owner_team = body.owner_team ?? existing.owner_team;
    const priority = body.priority ?? existing.priority;
    const escalation_timeout_minutes =
      body.escalation_timeout_minutes ?? existing.escalation_timeout_minutes;
    const slo_target = body.slo_target ?? existing.slo_target;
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
    return c.json(find(existing.id));
  });

  app.put('/:id/rotation', zValidator('json', rotationSchema, onInvalid), (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const body = c.req.valid('json');
    saveServiceRotation(db, existing.id, {
      people: body.people,
      handover_weekday: WEEKDAYS.indexOf(body.handover_weekday),
      start_date: body.start_date ?? now().toISOString().slice(0, 10),
    });
    const saved = loadServiceRotation(db, existing.id);
    return c.json(saved ? rotationToApi(saved) : undefined);
  });

  app.get('/:id/rotation', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const rotation = loadServiceRotation(db, existing.id);
    if (!rotation) return c.json({ error: 'no rotation for service' }, 404);
    return c.json(rotationToApi(rotation));
  });

  app.get('/:id/on-call', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const rotation = loadServiceRotation(db, existing.id);
    if (!rotation) return c.json({ error: 'no rotation for service' }, 404);
    const onCall = currentServiceOnCall(rotation, now());
    if (!onCall) return c.json({ error: 'rotation has not started' }, 404);
    return c.json({ service_id: existing.id, ...onCall });
  });

  app.delete('/:id', (c) => {
    const parsed = idSchema.safeParse(c.req.param());
    const existing = parsed.success ? find(parsed.data.id) : undefined;
    if (!existing) return c.json({ error: `service ${c.req.param('id')} not found` }, 404);
    const referenced = db.prepare('SELECT 1 FROM incidents WHERE service_id = ? LIMIT 1').get(existing.id);
    if (referenced) return c.json({ error: 'service has incidents' }, 409);
    db.prepare('DELETE FROM services WHERE id = ?').run(existing.id);
    return c.body(null, 204);
  });

  return app;
}
