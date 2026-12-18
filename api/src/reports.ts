import type { Db } from './db.js';
import type { ActionItemListRow } from './db.js';
import { loadMaintenanceIntervals, loadSloIncidents, type IncidentRow } from './budget-alerts.js';
import { isOverdue } from './domain/action-items.js';
import {
  computeResponseTimes,
  type ResponseTimesIncident,
  type ResponseTimesReport,
  type ResponseTimesService,
} from './domain/response-times.js';
import { computeSlo } from './domain/slo.js';
import { computeWeeklyVolume, type VolumeIncident, type VolumeWeek } from './domain/volume.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export type Range = { fromMs: number; toMs: number; from: string; to: string };

// `to` defaults to now (injected clock), `from` to `to` - defaultDays. Bounds are normalised
// to toISOString() (UTC, Z, ms) because stored created_at values have that form.
export function parseRange(
  q: { from?: string | undefined; to?: string | undefined },
  now: Date,
  defaultDays: number,
): Range | { issues: object[] } {
  const toMs = q.to === undefined ? now.getTime() : Date.parse(q.to);
  const fromMs = q.from === undefined ? toMs - defaultDays * DAY_MS : Date.parse(q.from);
  if (fromMs > toMs) return { issues: [{ code: 'custom', path: ['from'], message: 'from must not be after to' }] };
  return { fromMs, toMs, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

export type ReportScope = {
  team?: string | undefined;
  serviceId?: number | undefined;
  includeLoadtest?: boolean | undefined;
};

// Case-sensitive prefix match (SQLite LIKE ignores ASCII case, so use substr).
export const NOT_LOADTEST = (col: string): string => `substr(${col}, 1, 9) <> 'loadtest-'`;

export function loadResponseTimes(
  db: Db,
  now: Date,
  range: Range,
  scope: ReportScope,
): { report: ResponseTimesReport; services: number; incidents: number } {
  const where: string[] = [];
  const sParams: Array<string | number> = [];
  if (scope.team !== undefined) {
    where.push('owner_team = ?');
    sParams.push(scope.team);
  }
  if (scope.serviceId !== undefined) {
    where.push('id = ?');
    sParams.push(scope.serviceId);
  }
  if (scope.includeLoadtest !== true) where.push(NOT_LOADTEST('name'));
  const services = db
    .prepare(
      `SELECT id, name, owner_team FROM services${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id`,
    )
    .all(...sParams) as ResponseTimesService[];

  let incidents: ResponseTimesIncident[] = [];
  if (services.length > 0) {
    const ids = services.map((s) => s.id);
    incidents = db
      .prepare(
        `SELECT service_id, created_at, acknowledged_at, resolved_at FROM incidents
         WHERE created_at >= ? AND created_at <= ? AND service_id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(range.from, range.to, ...ids) as ResponseTimesIncident[];
  }

  const maintenance = loadMaintenanceIntervals(db, now, scope.serviceId, new Date(range.fromMs));
  const report = computeResponseTimes({ services, incidents, maintenance });
  return { report, services: services.length, incidents: incidents.length };
}

export function loadVolume(
  db: Db,
  range: Range,
  scope: ReportScope,
): { weeks: VolumeWeek[]; total: number } {
  const params: Array<string | number> = [range.from, range.to];
  let filters = '';
  if (scope.team !== undefined) {
    filters += ' AND s.owner_team = ?';
    params.push(scope.team);
  }
  if (scope.serviceId !== undefined) {
    filters += ' AND i.service_id = ?';
    params.push(scope.serviceId);
  }
  if (scope.includeLoadtest !== true) filters += ` AND ${NOT_LOADTEST('s.name')}`;
  const incidents = db
    .prepare(
      `SELECT i.created_at, i.severity FROM incidents i
       JOIN services s ON s.id = i.service_id
       WHERE i.created_at >= ? AND i.created_at <= ?${filters}`,
    )
    .all(...params) as VolumeIncident[];
  return { weeks: computeWeeklyVolume(incidents, range.fromMs, range.toMs), total: incidents.length };
}

export type SloRow = {
  service_id: number;
  service_name: string;
  owner_team: string;
  slo_target: number;
  availability_percent: number;
  budget_remaining_seconds: number;
};

// Current 30-day SLO window as of `at`, same numbers per service as GET /slo (archived services included). Read-only: no alert evaluation.
export function loadSloRows(db: Db, at: Date, team?: string, includeLoadtest = false, serviceId?: number): SloRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (team !== undefined) {
    where.push('owner_team = ?');
    params.push(team);
  }
  if (serviceId !== undefined) {
    where.push('id = ?');
    params.push(serviceId);
  }
  if (!includeLoadtest) where.push(NOT_LOADTEST('name'));
  const services = db
    .prepare(
      `SELECT id, name, owner_team, slo_target FROM services${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id`,
    )
    .all(...params) as { id: number; name: string; owner_team: string; slo_target: number }[];
  const byService = new Map<number, IncidentRow[]>();
  for (const i of loadSloIncidents(db, at)) {
    const list = byService.get(i.service_id);
    if (list) list.push(i);
    else byService.set(i.service_id, [i]);
  }
  const maintenance = loadMaintenanceIntervals(db, at);
  return services.map((s) => {
    const r = computeSlo({
      target: s.slo_target,
      incidents: byService.get(s.id) ?? [],
      now: at,
      maintenance: maintenance.get(s.id) ?? [],
    });
    return {
      service_id: s.id,
      service_name: s.name,
      owner_team: s.owner_team,
      slo_target: r.target,
      availability_percent: r.availability_percent,
      budget_remaining_seconds: r.budget_remaining_seconds,
    };
  });
}

export type ActionItemFilter = {
  overdue?: boolean | undefined;
  status?: 'open' | 'done' | undefined;
  owner?: string | undefined;
  serviceId?: number | undefined;
  team?: string | undefined;
  q?: string | undefined;
  incidentId?: number | undefined;
  includeLoadtest?: boolean | undefined;
  since?: string | undefined;
  dueBefore?: string | undefined;
  order?: 'asc' | 'desc' | undefined;
};

const ACTION_ITEM_ORDER_BY = {
  default: 'ai.due_date, ai.id',
  asc: 'ai.created_at ASC, ai.id ASC',
  desc: 'ai.created_at DESC, ai.id DESC',
} as const;

export function queryActionItems(db: Db, today: string, f: ActionItemFilter): ActionItemListRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.overdue === true) {
    where.push("ai.status = 'open' AND ai.due_date < ?");
    params.push(today);
  }
  if (f.status !== undefined) {
    where.push('ai.status = ?');
    params.push(f.status);
  }
  if (f.owner !== undefined) {
    where.push('LOWER(ai.owner_email) = LOWER(?)');
    params.push(f.owner);
  }
  if (f.serviceId !== undefined) {
    where.push('i.service_id = ?');
    params.push(f.serviceId);
  }
  if (f.incidentId !== undefined) {
    where.push('pm.incident_id = ?');
    params.push(f.incidentId);
  }
  if (f.team !== undefined) {
    where.push('s.owner_team = ?');
    params.push(f.team);
  }
  if (f.q !== undefined) {
    where.push('instr(LOWER(ai.title), LOWER(?)) > 0');
    params.push(f.q);
  }
  if (f.since !== undefined) {
    where.push('ai.created_at >= ?');
    params.push(f.since);
  }
  if (f.dueBefore !== undefined) {
    where.push('ai.due_date < ?');
    params.push(f.dueBefore);
  }
  if (f.includeLoadtest === false) where.push(NOT_LOADTEST('s.name'));
  const rows = db
    .prepare(
      `SELECT ai.*, pm.incident_id AS incident_id, i.service_id AS service_id, s.name AS service_name
       FROM action_items ai
       JOIN postmortems pm ON pm.id = ai.postmortem_id
       JOIN incidents i ON i.id = pm.incident_id
       JOIN services s ON s.id = i.service_id
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY ${ACTION_ITEM_ORDER_BY[f.order ?? 'default']}`,
    )
    .all(...params) as Omit<ActionItemListRow, 'overdue'>[];
  const items: ActionItemListRow[] = rows.map((r) => ({ ...r, overdue: isOverdue(r, today) }));
  return f.overdue === false ? items.filter((r) => !r.overdue) : items;
}

export type ActionItemSummaryRow = { owner_email: string; open: number; overdue: number; done: number };

/** Per-owner counts. `open` is every not-done item, so `overdue` is a subset of it. The overdue rule
 * (status open and due_date < today) must stay in step with `isOverdue` in domain/action-items.ts. */
export function queryActionItemSummary(db: Db, today: string, serviceId?: number, team?: string): ActionItemSummaryRow[] {
  const params: (string | number)[] = [today];
  const conditions: string[] = [];
  if (serviceId !== undefined) {
    conditions.push('i.service_id = ?');
    params.push(serviceId);
  }
  if (team !== undefined) {
    conditions.push('s.owner_team = ?');
    params.push(team);
  }
  const where = conditions.length === 0 ? '' : `WHERE postmortem_id IN (SELECT pm.id FROM postmortems pm JOIN incidents i ON i.id = pm.incident_id JOIN services s ON s.id = i.service_id WHERE ${conditions.join(' AND ')})`;
  return db
    .prepare(
      `SELECT LOWER(TRIM(owner_email)) AS owner_email,
              COALESCE(SUM(status = 'open'), 0) AS open,
              COALESCE(SUM(status = 'open' AND due_date < ?), 0) AS overdue,
              COALESCE(SUM(status = 'done'), 0) AS done
       FROM action_items
       ${where}
       GROUP BY LOWER(TRIM(owner_email))
       ORDER BY overdue DESC, owner_email ASC`,
    )
    .all(...params) as ActionItemSummaryRow[];
}

export type OwnerCountRow = { owner: string; open: number; done: number };

/** Per-owner open/done counts from summary rows, most open first; ties break by owner so the order is stable. */
export function toByOwner(rows: ActionItemSummaryRow[]): OwnerCountRow[] {
  return rows
    .map((r) => ({ owner: r.owner_email, open: r.open, done: r.done }))
    .sort((a, b) => b.open - a.open || (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0));
}
