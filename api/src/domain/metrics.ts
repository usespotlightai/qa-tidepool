export type MetricsService = { id: number; name: string };

export type MetricsIncident = {
  service_id: number;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
};

export type ServiceMetrics = {
  service_id: number;
  service_name: string;
  incident_count: number;
  mtta_seconds: number | null;
  mttr_seconds: number | null;
};

// Seconds from `from` to `to`, or null when either is unparseable or the
// duration is negative (clamping would bias the mean).
const durationSeconds = (from: string, to: string | null): number | null => {
  if (to === null) return null;
  const seconds = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isNaN(seconds) || seconds < 0 ? null : seconds;
};

const mean = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;

export function computeServiceMetrics(
  services: MetricsService[],
  incidents: MetricsIncident[],
): ServiceMetrics[] {
  return services.map((service) => {
    const own = incidents.filter((i) => i.service_id === service.id);
    const acks: number[] = [];
    const resolves: number[] = [];
    for (const i of own) {
      const ack = durationSeconds(i.created_at, i.acknowledged_at);
      if (ack !== null) acks.push(ack);
      const res = durationSeconds(i.created_at, i.resolved_at);
      if (res !== null) resolves.push(res);
    }
    return {
      service_id: service.id,
      service_name: service.name,
      incident_count: own.length,
      mtta_seconds: mean(acks),
      mttr_seconds: mean(resolves),
    };
  });
}
