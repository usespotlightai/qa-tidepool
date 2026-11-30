export type ResponseTimesService = { id: number; name: string; owner_team: string };
export type ResponseTimesIncident = {
  service_id: number;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
};

export type MetricSummary = {
  count: number;
  median_seconds: number | null;
  p90_seconds: number | null;
};

export type ServiceResponseTimes = {
  service_id: number;
  service_name: string;
  owner_team: string;
  incident_count: number;
  mtta: MetricSummary;
  mttr: MetricSummary;
};

export type TeamResponseTimes = {
  team: string;
  incident_count: number;
  mtta: MetricSummary;
  mttr: MetricSummary;
};

export type ResponseTimesReport = {
  services: ServiceResponseTimes[];
  teams: TeamResponseTimes[];
};

/** Nearest-rank percentile (p in 1..100, integer) of an ascending-sorted list; null when empty. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p * sorted.length) / 100);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? null;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** ms of [startMs, endMs] left after removing overlap with merged, non-overlapping intervals. */
export function subtractOverlap(
  startMs: number,
  endMs: number,
  intervals: [number, number][],
): number {
  let overlap = 0;
  for (const [s, e] of intervals) {
    const lo = Math.max(s, startMs);
    const hi = Math.min(e, endMs);
    if (hi > lo) overlap += hi - lo;
  }
  return endMs - startMs - overlap;
}

export function summarize(samples: number[]): MetricSummary {
  const sorted = [...samples].sort((a, b) => a - b);
  return { count: sorted.length, median_seconds: median(sorted), p90_seconds: percentile(sorted, 90) };
}

type Pool = { incidents: number; mtta: number[]; mttr: number[] };

function sample(
  createdMs: number,
  end: string | null,
  intervals: [number, number][],
): number | null {
  if (end === null) return null;
  const endMs = Date.parse(end);
  if (Number.isNaN(createdMs) || Number.isNaN(endMs) || endMs < createdMs) return null;
  return subtractOverlap(createdMs, endMs, intervals) / 1000;
}

export function computeResponseTimes(input: {
  services: ResponseTimesService[];
  incidents: ResponseTimesIncident[];
  maintenance: Map<number, [number, number][]>;
}): ResponseTimesReport {
  const pools = new Map<number, Pool>();
  const services = [...input.services].sort((a, b) => a.id - b.id);
  for (const s of services) pools.set(s.id, { incidents: 0, mtta: [], mttr: [] });
  for (const inc of input.incidents) {
    const pool = pools.get(inc.service_id);
    if (!pool) continue;
    pool.incidents += 1;
    const intervals = input.maintenance.get(inc.service_id) ?? [];
    const createdMs = Date.parse(inc.created_at);
    const a = sample(createdMs, inc.acknowledged_at, intervals);
    if (a !== null) pool.mtta.push(a);
    const r = sample(createdMs, inc.resolved_at, intervals);
    if (r !== null) pool.mttr.push(r);
  }

  const teamPools = new Map<string, Pool>();
  const serviceRows: ServiceResponseTimes[] = [];
  for (const s of services) {
    const pool = pools.get(s.id) as Pool;
    serviceRows.push({
      service_id: s.id,
      service_name: s.name,
      owner_team: s.owner_team,
      incident_count: pool.incidents,
      mtta: summarize(pool.mtta),
      mttr: summarize(pool.mttr),
    });
    const t = teamPools.get(s.owner_team) ?? { incidents: 0, mtta: [], mttr: [] };
    t.incidents += pool.incidents;
    t.mtta.push(...pool.mtta);
    t.mttr.push(...pool.mttr);
    teamPools.set(s.owner_team, t);
  }
  const teams = [...teamPools.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((team): TeamResponseTimes => {
      const t = teamPools.get(team) as Pool;
      return { team, incident_count: t.incidents, mtta: summarize(t.mtta), mttr: summarize(t.mttr) };
    });
  return { services: serviceRows, teams };
}
