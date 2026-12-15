import { Hono } from 'hono';
import { z } from 'zod';
import type { ActionItemRow, Db, PostmortemRow } from '../db.js';
import { renderIncidentMarkdown, type IncidentExport } from '../domain/incident-export.js';
import { listEscalations } from '../escalations.js';
import { noSniff, noStore } from '../http.js';
import { loadTags } from '../incident-tags.js';
import { loadWatchers } from '../incident-watchers.js';
import { listPublicUpdates } from '../public-updates.js';
import { listTimeline } from '../timeline.js';
import { invalidRequest, parseId } from '../validation.js';
import { findIncident } from './incidents.js';
import { serializePostmortem } from './postmortems.js';
import type { RegisterFn } from './deps.js';

const querySchema = z.object({ format: z.enum(['json', 'md']).default('json') });

export function incidentExportRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  app.get('/:id/export', noStore, noSniff, (c) => {
    const startedAt = performance.now();
    const rawId = c.req.param('id');
    const id = parseId(rawId);
    const incident = id === undefined ? undefined : findIncident(db, id);
    // 404 wins over a bad format, so the format is checked here, not by validator middleware.
    if (!incident) return c.json({ error: `incident ${rawId} not found` }, 404);

    // `format=a&format=b` is rejected: only a single value is a valid format.
    const queries = c.req.queries('format');
    const parsed = querySchema.safeParse({ format: queries && queries.length === 1 ? queries[0] : queries });
    if (!parsed.success) {
      console.log(`incident.export_rejected incident_id=${incident.id} reason=bad_format`);
      return invalidRequest(c, parsed.error.issues);
    }
    const format = parsed.data.format;
    const disposition = `attachment; filename="incident-${incident.id}.${format}"`;

    const pmRow = db.prepare('SELECT * FROM postmortems WHERE incident_id = ?').get(incident.id) as
      | PostmortemRow
      | undefined;
    const postmortem = pmRow ? serializePostmortem(pmRow) : null;
    const actionItems = pmRow
      ? (db.prepare('SELECT * FROM action_items WHERE postmortem_id = ? ORDER BY id').all(pmRow.id) as ActionItemRow[])
      : [];
    const data: IncidentExport = {
      version: 1,
      exported_at: now().toISOString(),
      incident,
      tags: loadTags(db, incident.id),
      watchers: loadWatchers(db, incident.id),
      timeline: listTimeline(db, incident.id),
      public_updates: listPublicUpdates(db, incident.id, 'asc'),
      escalations: listEscalations(db, incident.id),
      postmortem,
      action_items: actionItems,
    };
    console.log(
      `incident.exported incident_id=${incident.id} format=${format} tags=${data.tags.length} watchers=${data.watchers.length} timeline=${data.timeline.length} public_updates=${data.public_updates.length} escalations=${data.escalations.length} has_postmortem=${postmortem !== null} action_items=${actionItems.length} ms=${Math.round(performance.now() - startedAt)}`,
    );
    if (format === 'md') {
      const svc = db.prepare('SELECT name FROM services WHERE id = ?').get(incident.service_id) as
        | { name: string }
        | undefined;
      return c.body(renderIncidentMarkdown(data, svc?.name ?? null), 200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': disposition,
      });
    }
    return c.json(data, 200, { 'Content-Disposition': disposition });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/incidents', incidentExportRoutes(d.db, d.now));
};
