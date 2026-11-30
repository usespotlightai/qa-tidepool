import { Hono } from 'hono';
import type { Db, MaintenanceRow } from '../db.js';
import { activeWindowAt, maintenanceState } from '../domain/maintenance.js';
import { deriveServiceStatus } from '../domain/public-status.js';
import { loadMaintenanceWindows } from './maintenance.js';

// Only these fields of a window are public; never spread a row (it carries ids and canceled_at).
const publicWindow = (w: MaintenanceRow | undefined) =>
  w ? { title: w.title, description: w.description, starts_at: w.starts_at, ends_at: w.ends_at } : null;

export function publicRoutes(db: Db, now: () => Date): Hono {
  const app = new Hono();

  // GET /status: derived per-service status. Three queries regardless of the number of services.
  app.get('/status', (c) => {
    const at = now();
    const services = db.prepare('SELECT id, name FROM services ORDER BY id').all() as {
      id: number;
      name: string;
    }[];
    const windows = loadMaintenanceWindows(db, { from: at }).filter((w) => w.canceled_at === null);
    const open = db.prepare("SELECT service_id, severity FROM incidents WHERE status != 'resolved'").all() as {
      service_id: number;
      severity: string;
    }[];

    const windowsBy = new Map<number, MaintenanceRow[]>();
    for (const w of windows) windowsBy.set(w.service_id, [...(windowsBy.get(w.service_id) ?? []), w]);
    const severitiesBy = new Map<number, string[]>();
    for (const i of open) severitiesBy.set(i.service_id, [...(severitiesBy.get(i.service_id) ?? []), i.severity]);

    const counts = { outage: 0, degraded: 0, maintenance: 0 };
    const body = services.map((s) => {
      const own = windowsBy.get(s.id) ?? [];
      const active = activeWindowAt(own, at);
      const next = own.find((w) => maintenanceState(w, at) === 'scheduled');
      const status = deriveServiceStatus({ activeWindow: active, openSeverities: severitiesBy.get(s.id) ?? [] });
      if (status !== 'operational') counts[status]++;
      return {
        id: s.id,
        name: s.name,
        status,
        active_maintenance: publicWindow(active),
        next_maintenance: publicWindow(next),
      };
    });
    console.log(JSON.stringify({ event: 'public.status', services: body.length, ...counts }));
    return c.json({ generated_at: at.toISOString(), services: body });
  });

  return app;
}
