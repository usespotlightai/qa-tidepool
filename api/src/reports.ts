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

export type ReportScope = { team?: string | undefined; serviceId?: number | undefined };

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

// Current 30-day SLO window as of `at`, same numbers as GET /slo. Read-only: no alert evaluation.
export function loadSloRows(db: Db, at: Date, team?: string): SloRow[] {
  const services = (
    team === undefined
      ? db.prepare('SELECT id, name, owner_team, slo_target FROM services ORDER BY id').all()
      : db
          .prepare('SELECT id, name, owner_team, slo_target FROM services WHERE owner_team = ? ORDER BY id')
          .all(team)
  ) as { id: number; name: string; owner_team: string; slo_target: number }[];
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
};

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
  if (f.team !== undefined) {
    where.push('s.owner_team = ?');
    params.push(f.team);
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
  return f.overdue === false ? items.filter((r) => !r.overdue) : items;
}
