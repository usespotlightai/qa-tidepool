import type { Db } from './db.js';
import { budgetAlertEventData, recordEvent } from './webhook-events.js';
import { computeSlo, downtimeMs, WINDOW_DAYS, type SloIncident } from './domain/slo.js';
import { mergedIntervals, type MaintenanceWindow } from './domain/maintenance.js';

export const DEFAULT_BURN_THRESHOLD = 14.4;

export type SloService = { id: number; name: string; slo_target: number };
export type IncidentRow = SloIncident & { service_id: number };
export type BudgetAlert = {
  id: number;
  service_id: number;
  triggered_at: string;
  resolved_at: string | null;
  burn_rate_1h: number;
  threshold: number;
};

const DAY_MS = 24 * 3_600_000;

// SEV1/SEV2 incidents whose interval can touch the window. Timestamps are toISOString()
// text, so string comparison is chronological; computeSlo clips exactly.
export function loadSloIncidents(db: Db, at: Date, serviceId?: number, from?: Date): IncidentRow[] {
  const windowStart = (from ?? new Date(at.getTime() - WINDOW_DAYS * DAY_MS)).toISOString();
  const params: (string | number)[] = [at.toISOString(), windowStart];
  let sql = `SELECT service_id, severity, created_at, resolved_at FROM incidents
    WHERE severity IN ('SEV1', 'SEV2') AND created_at < ? AND (resolved_at IS NULL OR resolved_at >= ?)`;
  if (serviceId !== undefined) {
    sql += ' AND service_id = ?';
    params.push(serviceId);
  }
  return db.prepare(sql).all(...params) as IncidentRow[];
}

// Merged maintenance intervals that happened by `at`, per service, from one query. `from`
// defaults to the start of the 30-day SLO window ending at `at`. Services without windows have
// no entry.
export function loadMaintenanceIntervals(
  db: Db,
  at: Date,
  serviceId?: number,
  from?: Date,
): Map<number, [number, number][]> {
  const start = (from ?? new Date(at.getTime() - WINDOW_DAYS * DAY_MS)).toISOString();
  const params: (string | number)[] = [at.toISOString(), start];
  let sql = `SELECT id, service_id, starts_at, ends_at, canceled_at FROM maintenance_windows
    WHERE starts_at < ? AND ends_at > ?`;
  if (serviceId !== undefined) {
    sql += ' AND service_id = ?';
    params.push(serviceId);
  }
  const grouped = new Map<number, MaintenanceWindow[]>();
  for (const w of db.prepare(sql).all(...params) as MaintenanceWindow[]) {
    const list = grouped.get(w.service_id);
    if (list) list.push(w);
    else grouped.set(w.service_id, [w]);
  }
  const out = new Map<number, [number, number][]>();
  for (const [id, list] of grouped) out.set(id, mergedIntervals(list, at));
  return out;
}

/**
 * Downtime in ms per service (every service has an entry) for `[start, end)`, with each
 * service's maintenance excluded. Unresolved incidents run to `now`; maintenance never extends
 * past `now`.
 */
export function downtimeByService(
  db: Db,
  start: Date,
  end: Date,
  now: Date,
  serviceId?: number,
): Map<number, number> {
  const lookupEnd = end.getTime() < now.getTime() ? end : now;
  const incidents = new Map<number, IncidentRow[]>();
  for (const i of loadSloIncidents(db, lookupEnd, serviceId, start)) {
    const list = incidents.get(i.service_id);
    if (list) list.push(i);
    else incidents.set(i.service_id, [i]);
  }
  const maintenance = loadMaintenanceIntervals(db, lookupEnd, serviceId, start);
  const ids = (
    serviceId === undefined
      ? db.prepare('SELECT id FROM services ORDER BY id').all()
      : db.prepare('SELECT id FROM services WHERE id = ?').all(serviceId)
  ) as { id: number }[];
  const out = new Map<number, number>();
  for (const { id } of ids) {
    out.set(id, downtimeMs(incidents.get(id) ?? [], start, end, now, maintenance.get(id) ?? []));
  }
  return out;
}

export function getOpenAlert(db: Db, serviceId: number): BudgetAlert | null {
  return (
    (db
      .prepare('SELECT * FROM budget_alerts WHERE service_id = ? AND resolved_at IS NULL')
      .get(serviceId) as BudgetAlert | undefined) ?? null
  );
}

export function listAlerts(db: Db, serviceId: number, since?: Date, order: 'asc' | 'desc' = 'desc', limit?: number, offset?: number): BudgetAlert[] {
  // Ids are AUTOINCREMENT and rise with triggered_at, so id order is creation order.
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  // triggered_at is always stored as toISOString(), so string order is instant order.
  const where = since === undefined ? '' : ' AND triggered_at >= ?';
  // SQLite needs a LIMIT before OFFSET; -1 means no limit.
  const page = offset ? ' LIMIT ? OFFSET ?' : limit === undefined ? '' : ' LIMIT ?';
  const params = [serviceId, ...(since === undefined ? [] : [since.toISOString()])];
  if (offset) params.push(limit ?? -1, offset);
  else if (limit !== undefined) params.push(limit);
  return db
    .prepare(`SELECT * FROM budget_alerts WHERE service_id = ?${where} ORDER BY id ${dir}${page}`)
    .all(...params) as BudgetAlert[];
}

export function countAlerts(db: Db, serviceId: number, since?: Date): number {
  const row = (
    since === undefined
      ? db.prepare('SELECT COUNT(*) AS n FROM budget_alerts WHERE service_id = ?').get(serviceId)
      : db
          .prepare('SELECT COUNT(*) AS n FROM budget_alerts WHERE service_id = ? AND triggered_at >= ?')
          .get(serviceId, since.toISOString())
  ) as { n: number };
  return row.n;
}

/**
 * Syncs alert state to the current 1h burn rate: opens one alert per crossing, resolves it when
 * the rate drops below the threshold. Idempotent; logs only on a state change.
 */
export function evaluateBudgetAlerts(
  db: Db,
  now: Date,
  threshold: number,
  serviceId?: number,
): { opened: number; resolved: number } {
  const stamp = now.toISOString();
  return db.transaction(() => {
    const services = (
      serviceId === undefined
        ? db.prepare('SELECT id, name, slo_target FROM services ORDER BY id').all()
        : db.prepare('SELECT id, name, slo_target FROM services WHERE id = ?').all(serviceId)
    ) as SloService[];
    const byService = new Map<number, IncidentRow[]>();
    for (const i of loadSloIncidents(db, now, serviceId)) {
      const list = byService.get(i.service_id);
      if (list) list.push(i);
      else byService.set(i.service_id, [i]);
    }
    const maintenance = loadMaintenanceIntervals(db, now, serviceId);
    let opened = 0;
    let resolved = 0;
    for (const s of services) {
      const svcIncidents = byService.get(s.id) ?? [];
      const svcMaintenance = maintenance.get(s.id) ?? [];
      const burn = computeSlo({
        target: s.slo_target,
        incidents: svcIncidents,
        now,
        maintenance: svcMaintenance,
      }).burn_rate_1h;
      const open = getOpenAlert(db, s.id);
      const hourAgo = new Date(now.getTime() - 3_600_000);
      const maintenanceExcludedMs =
        downtimeMs(svcIncidents, hourAgo, now, now) - downtimeMs(svcIncidents, hourAgo, now, now, svcMaintenance);
      if (burn >= threshold && !open) {
        const alertId = Number(
          db
            .prepare('INSERT INTO budget_alerts (service_id, triggered_at, burn_rate_1h, threshold) VALUES (?, ?, ?, ?)')
            .run(s.id, stamp, burn, threshold).lastInsertRowid,
        );
        const alert = db.prepare('SELECT * FROM budget_alerts WHERE id = ?').get(alertId) as BudgetAlert;
        recordEvent(db, { type: 'budget.alert', service_id: s.id, data: budgetAlertEventData(alert) }, now);
        opened++;
        console.log(JSON.stringify({ event: 'budget_alert_opened', service_id: s.id, burn_rate_1h: burn, threshold, maintenance_excluded_ms: maintenanceExcludedMs }));
      } else if (burn < threshold && open) {
        db.prepare('UPDATE budget_alerts SET resolved_at = ? WHERE id = ?').run(stamp, open.id);
        resolved++;
        console.log(JSON.stringify({ event: 'budget_alert_resolved', service_id: s.id, burn_rate_1h: burn, threshold, maintenance_excluded_ms: maintenanceExcludedMs }));
      }
    }
    return { opened, resolved };
  })();
}
