import { Hono } from 'hono';
import { z } from 'zod';
import type { Db, MaintenanceRow } from '../db.js';
import { activeWindowAt, maintenanceState } from '../domain/maintenance.js';
import { dailyUptime, deriveServiceStatus, isProbeDown } from '../domain/public-status.js';
import { loadSloIncidents, type IncidentRow } from '../budget-alerts.js';
import { loadMaintenanceWindows } from './maintenance.js';
import { validateQuery } from '../validation.js';
import { latestProbeResults } from './probes.js';
import { listPublicUpdatesFor } from '../public-updates.js';
import type { RegisterFn } from './deps.js';
import { corpSameOrigin, noSniff, noStore } from '../http.js';
import { etagMatches, weakEtag } from '../etag.js';

const DAY_MS = 86_400_000;
const incidentsQuerySchema = z.object({ service_id: z.coerce.number().int().positive().optional() });

// /incidents only; /status shares incidentsQuerySchema and must not accept limit.
const INCIDENTS_LIMIT_MSG = 'limit must be an integer between 1 and 100';
const incidentsListQuerySchema = incidentsQuerySchema.extend({
  limit: z.coerce
    .number(INCIDENTS_LIMIT_MSG)
    .int(INCIDENTS_LIMIT_MSG)
    .min(1, INCIDENTS_LIMIT_MSG)
    .max(100, INCIDENTS_LIMIT_MSG)
    .optional(),
});

const MAX_UPTIME_DAYS = 90;
const DAYS_MESSAGE = `days must be between 1 and ${MAX_UPTIME_DAYS}`;
const uptimeQuerySchema = z.object({
  days: z
    .coerce.number({ message: DAYS_MESSAGE })
    .int(DAYS_MESSAGE)
    .min(1, DAYS_MESSAGE)
    .max(MAX_UPTIME_DAYS, DAYS_MESSAGE)
    .optional(),
  service_id: z.coerce.number().int().positive().optional(),
});

// Only these fields of a window are public; never spread a row (it carries ids and canceled_at).
const publicWindow = (w: MaintenanceRow | undefined) =>
  w ? { title: w.title, description: w.description, starts_at: w.starts_at, ends_at: w.ends_at } : null;

export function publicRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  // GET /status: derived per-service status. Archived services are omitted. Five queries regardless of the number of services.
  app.get('/status', noStore, noSniff, corpSameOrigin, validateQuery(incidentsQuerySchema), (c) => {
    const { service_id } = c.req.valid('query');
    const at = now();
    const services = db
      .prepare(`SELECT id, name FROM services WHERE archived_at IS NULL${service_id === undefined ? '' : ' AND id = ?'} ORDER BY id`)
      .all(...(service_id === undefined ? [] : [service_id])) as {
      id: number;
      name: string;
    }[];
    const windows = loadMaintenanceWindows(db, { from: at, serviceId: service_id }).filter((w) => w.canceled_at === null);
    const open = db
      .prepare(`SELECT service_id, severity FROM incidents WHERE status != 'resolved'${service_id === undefined ? '' : ' AND service_id = ?'}`)
      .all(...(service_id === undefined ? [] : [service_id])) as {
      service_id: number;
      severity: string;
    }[];
    // Latest per probe first, staleness after: an old failure behind a newer pass never counts.
    const probeDownIds = new Set(
      latestProbeResults(db, service_id)
        .filter((r) => isProbeDown({ ok: r.ok === 1, checked_at: r.checked_at }, at))
        .map((r) => r.service_id),
    );

    const windowsBy = new Map<number, MaintenanceRow[]>();
    for (const w of windows) windowsBy.set(w.service_id, [...(windowsBy.get(w.service_id) ?? []), w]);
    const severitiesBy = new Map<number, string[]>();
    for (const i of open) severitiesBy.set(i.service_id, [...(severitiesBy.get(i.service_id) ?? []), i.severity]);

    const counts = { outage: 0, degraded: 0, maintenance: 0 };
    let probeDown = 0;
    const body = services.map((s) => {
      const own = windowsBy.get(s.id) ?? [];
      const active = activeWindowAt(own, at);
      const next = own.find((w) => maintenanceState(w, at) === 'scheduled');
      const down = probeDownIds.has(s.id);
      if (down) probeDown++;
      const status = deriveServiceStatus({
        activeWindow: active,
        openSeverities: severitiesBy.get(s.id) ?? [],
        probeDown: down,
      });
      if (status !== 'operational') counts[status]++;
      return {
        id: s.id,
        name: s.name,
        status,
        active_maintenance: publicWindow(active),
        next_maintenance: publicWindow(next),
      };
    });
    const { n: archivedHidden } = db.prepare('SELECT count(*) AS n FROM services WHERE archived_at IS NOT NULL').get() as {
      n: number;
    };
    // generated_at is the request clock, so the validator covers the services only.
    const etag = weakEtag(JSON.stringify(body));
    if (etagMatches(c.req.header('if-none-match'), etag)) {
      console.log(JSON.stringify({ event: 'public.status_not_modified', services: body.length, service_id: service_id ?? null }));
      return c.body(null, 304, { ETag: etag });
    }
    console.log(
      JSON.stringify({
        event: 'public.status',
        services: body.length,
        ...counts,
        probe_down: probeDown,
        service_id: service_id ?? null,
        archived_hidden: archivedHidden,
      }),
    );
    c.header('ETag', etag);
    return c.json({ generated_at: at.toISOString(), services: body });
  });

  // GET /incidents: incidents with a public update that are open or resolved within 90 days.
  // Two queries regardless of the number of incidents. Visibility follows the internal status;
  // the latest public status is only displayed.
  app.get('/incidents', noStore, noSniff, validateQuery(incidentsListQuerySchema), (c) => {
    const { service_id, limit } = c.req.valid('query');
    const t0 = performance.now();
    const cutoff = new Date(now().getTime() - 90 * DAY_MS).toISOString();
    const params: (string | number)[] = [cutoff];
    let filter = '';
    if (service_id !== undefined) {
      filter = ' AND i.service_id = ?';
      params.push(service_id);
    }
    if (limit !== undefined) params.push(limit);
    const rows = db
      .prepare(
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.created_at
         FROM incidents i JOIN services s ON s.id = i.service_id
         WHERE EXISTS (SELECT 1 FROM incident_updates u WHERE u.incident_id = i.id)
           AND (i.status != 'resolved' OR i.resolved_at >= ?)${filter}
         ORDER BY i.created_at DESC, i.id DESC${limit !== undefined ? ' LIMIT ?' : ''}`,
      )
      .all(...params) as { id: number; service_id: number; service_name: string; title: string; created_at: string }[];

    const updatesBy = new Map<number, { status: string; message: string; created_at: string }[]>();
    for (const u of listPublicUpdatesFor(db, rows.map((r) => r.id))) {
      const list = updatesBy.get(u.incident_id) ?? [];
      list.push({ status: u.status, message: u.message, created_at: u.created_at });
      updatesBy.set(u.incident_id, list);
    }
    const incidents = rows.map((r) => {
      const updates = updatesBy.get(r.id) ?? [];
      return {
        id: r.id,
        service_id: r.service_id,
        service_name: r.service_name,
        title: r.title,
        status: updates[updates.length - 1]?.status,
        started_at: r.created_at,
        updates,
      };
    });
    console.log(JSON.stringify({ event: 'public.incidents', count: incidents.length, service_id: service_id ?? null, limit: limit ?? null, duration_ms: Math.round(performance.now() - t0) }));
    return c.json({ incidents });
  });

  // GET /uptime: daily uptime for the last ?days= (1-90, default 90) UTC days. Incidents and windows load once for the range.
  app.get('/uptime', noStore, noSniff, validateQuery(uptimeQuerySchema), (c) => {
    const { days: queryDays, service_id } = c.req.valid('query');
    const days = queryDays ?? MAX_UPTIME_DAYS;
    const t0 = performance.now();
    const at = now();
    const from = new Date(Math.floor(at.getTime() / DAY_MS) * DAY_MS - (days - 1) * DAY_MS);
    const services = db
      .prepare(`SELECT id, name FROM services WHERE archived_at IS NULL${service_id === undefined ? '' : ' AND id = ?'} ORDER BY id`)
      .all(...(service_id === undefined ? [] : [service_id])) as {
      id: number;
      name: string;
    }[];
    const incidents = loadSloIncidents(db, at, service_id, from);
    const windows = loadMaintenanceWindows(db, { from, to: at, serviceId: service_id });
    const incidentsBy = new Map<number, IncidentRow[]>();
    for (const i of incidents) {
      const list = incidentsBy.get(i.service_id);
      if (list) list.push(i);
      else incidentsBy.set(i.service_id, [i]);
    }
    const windowsBy = new Map<number, MaintenanceRow[]>();
    for (const w of windows) {
      const list = windowsBy.get(w.service_id);
      if (list) list.push(w);
      else windowsBy.set(w.service_id, [w]);
    }

    const body = services.map((s) => ({
      id: s.id,
      name: s.name,
      days: dailyUptime({
        incidents: incidentsBy.get(s.id) ?? [],
        windows: windowsBy.get(s.id) ?? [],
        now: at,
        days,
      }),
    }));
    const payload = JSON.stringify({ days, services: body });
    const etag = weakEtag(payload);
    const notModified = etagMatches(c.req.header('if-none-match'), etag);
    console.log(
      JSON.stringify({
        event: notModified ? 'public.uptime.not_modified' : 'public.uptime',
        services: body.length,
        days,
        incidents: incidents.length,
        service_id: service_id ?? null,
        duration_ms: Math.round(performance.now() - t0),
      }),
    );
    if (notModified) return c.body(null, 304, { ETag: etag });
    return c.body(payload, 200, { 'Content-Type': 'application/json', ETag: etag });
  });

  return app;
}

export const register: RegisterFn = (app, d) => {
  app.route('/public', publicRoutes(d.db, d.now));
};
