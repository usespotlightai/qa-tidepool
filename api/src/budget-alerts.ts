import type { Db } from './db.js';
import { computeSlo, WINDOW_DAYS, type SloIncident } from './domain/slo.js';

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
export function loadSloIncidents(db: Db, at: Date, serviceId?: number): IncidentRow[] {
  const windowStart = new Date(at.getTime() - WINDOW_DAYS * DAY_MS).toISOString();
  const params: (string | number)[] = [at.toISOString(), windowStart];
  let sql = `SELECT service_id, severity, created_at, resolved_at FROM incidents
    WHERE severity IN ('SEV1', 'SEV2') AND created_at < ? AND (resolved_at IS NULL OR resolved_at >= ?)`;
  if (serviceId !== undefined) {
    sql += ' AND service_id = ?';
    params.push(serviceId);
  }
  return db.prepare(sql).all(...params) as IncidentRow[];
}

export function getOpenAlert(db: Db, serviceId: number): BudgetAlert | null {
  return (
    (db
      .prepare('SELECT * FROM budget_alerts WHERE service_id = ? AND resolved_at IS NULL')
      .get(serviceId) as BudgetAlert | undefined) ?? null
  );
}

export function listAlerts(db: Db, serviceId: number): BudgetAlert[] {
  return db
    .prepare('SELECT * FROM budget_alerts WHERE service_id = ? ORDER BY id DESC')
    .all(serviceId) as BudgetAlert[];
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
    let opened = 0;
    let resolved = 0;
    for (const s of services) {
      const burn = computeSlo({ target: s.slo_target, incidents: byService.get(s.id) ?? [], now }).burn_rate_1h;
      const open = getOpenAlert(db, s.id);
      if (burn >= threshold && !open) {
        db.prepare(
          'INSERT INTO budget_alerts (service_id, triggered_at, burn_rate_1h, threshold) VALUES (?, ?, ?, ?)',
        ).run(s.id, stamp, burn, threshold);
        opened++;
        console.log(JSON.stringify({ event: 'budget_alert_opened', service_id: s.id, burn_rate_1h: burn, threshold }));
      } else if (burn < threshold && open) {
        db.prepare('UPDATE budget_alerts SET resolved_at = ? WHERE id = ?').run(stamp, open.id);
        resolved++;
        console.log(JSON.stringify({ event: 'budget_alert_resolved', service_id: s.id, burn_rate_1h: burn, threshold }));
      }
    }
    return { opened, resolved };
  })();
}
