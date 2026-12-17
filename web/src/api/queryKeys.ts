import type { ActionItemFilters, ChannelFilters, DeliveryFilters, IncidentFilters, ReportFilters } from './client';

/** One key factory per resource; keys are hierarchical so invalidating `all` covers every variant. */
export const queryKeys = {
  services: {
    all: ['services'] as const,
    lists: () => ['services', 'list'] as const,
    list: (opts?: { archived?: boolean; q?: string }) => {
      const filters = { ...(opts?.archived ? { archived: true } : {}), ...(opts?.q ? { q: opts.q } : {}) };
      return Object.keys(filters).length ? (['services', 'list', filters] as const) : (['services', 'list'] as const);
    },
    detail: (id: number) => ['services', 'detail', id] as const,
    stats: (id: number) => ['services', 'stats', id] as const,
    incidents: (id: number, limit: number) => ['services', 'incidents', id, { limit }] as const,
    alerts: (id: number, limit: number) => ['services', 'alerts', id, { limit }] as const,
  },
  incidents: {
    all: ['incidents'] as const,
    lists: () => ['incidents', 'list'] as const,
    list: (filters: IncidentFilters) => ['incidents', 'list', filters] as const,
    page: (filters: IncidentFilters) => ['incidents', 'list', 'paged', filters] as const,
    detail: (id: number) => ['incidents', 'detail', id] as const,
    timeline: (id: number) => ['incidents', 'timeline', id] as const,
    escalations: (id: number) => ['incidents', 'escalations', id] as const,
    publicUpdates: (id: number) => ['incidents', 'public-updates', id] as const,
  },
  postmortems: {
    all: ['postmortems'] as const,
    byIncident: (incidentId: number) => ['postmortems', 'incident', incidentId] as const,
  },
  actionItems: {
    all: ['actionItems'] as const,
    list: (filters: ActionItemFilters) => ['actionItems', 'list', filters] as const,
  },
  slo: {
    all: ['slo'] as const,
    list: (team: string) => ['slo', 'list', team] as const,
    service: (id: number) => ['slo', 'service', id] as const,
  },
  maintenance: {
    byService: (serviceId: number) => ['maintenance', 'service', serviceId] as const,
  },
  oncall: {
    service: (serviceId: number) => ['oncall', 'service', serviceId] as const,
  },
  webhooks: {
    all: ['webhooks'] as const,
    list: () => ['webhooks', 'list'] as const,
    detail: (id: number) => ['webhooks', 'detail', id] as const,
    deliveries: (id: number, filters: DeliveryFilters) => ['webhooks', 'deliveries', id, filters] as const,
  },
  channels: {
    all: ['channels'] as const,
    list: (team: string, filters: ChannelFilters) => ['channels', 'list', team, filters] as const,
  },
  reports: {
    all: ['reports'] as const,
    summary: (filters: ReportFilters) => ['reports', 'summary', filters] as const,
  },
  public: {
    all: ['public'] as const,
    status: () => ['public', 'status'] as const,
    incidents: () => ['public', 'incidents'] as const,
    uptime: (days?: number) => ['public', 'uptime', days] as const,
  },
};
