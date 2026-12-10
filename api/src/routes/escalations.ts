import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { listEscalations } from '../escalations.js';
import { frameDeny, noSniff, noStore } from '../http.js';
import { parseId } from '../validation.js';
import type { RegisterFn } from './deps.js';

export function escalationsRoutes(db: Db): Hono {
  const app = new Hono();

  // A non-numeric id never matches an incident, so it is a plain 404.
  const incidentId = (param: Record<string, string>): number | undefined => {
    const id = parseId(param['id']);
    if (id === undefined) return undefined;
    const row = db.prepare('SELECT id FROM incidents WHERE id = ?').get(id);
    return row ? id : undefined;
  };

  app.get('/:id/escalations', noStore, noSniff, frameDeny, (c) => {
    const id = incidentId(c.req.param());
    if (id === undefined) return c.json({ error: `incident ${c.req.param('id')} not found` }, 404);
    const rows = listEscalations(db, id);
    console.info(`incident.escalations_list incident_id=${id} count=${rows.length}`);
    return c.json(rows, 200, { 'X-Total-Count': String(rows.length) });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', escalationsRoutes(d.db));
};
