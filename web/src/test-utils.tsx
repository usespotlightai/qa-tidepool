import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation, type InitialEntry } from 'react-router-dom';
import { vi } from 'vitest';
import { ApiProvider } from './api/ApiContext';
import { TimeZoneProvider } from './TimeZoneContext';
import type { ApiClient } from './api/client';
import type { ActionItem, Channel, EmailChannel, SlackChannel, Incident, MaintenanceWindow, Postmortem, PublicIncident, PublicService, PublicServiceUptime, ResponseTimesReport, VolumeReport, Service, ServiceOnCall, ServiceRotation, ServiceBudgetAlert, ServiceStats, SloReport, WebhookAttempt, WebhookDelivery, WebhookSubscription } from './api/types';

export function makeFakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const notImplemented = () => vi.fn().mockRejectedValue(new Error('not implemented'));
  return {
    listServices: notImplemented(),
    getService: notImplemented(),
    createService: notImplemented(),
    updateService: notImplemented(),
    archiveService: notImplemented(),
    unarchiveService: notImplemented(),
    deleteService: notImplemented(),
    getServiceRotation: notImplemented(),
    getServiceOnCall: notImplemented(),
    getServiceStats: notImplemented(),
    getServiceSlo: notImplemented(),
    listServiceIncidents: notImplemented(),
    listServiceAlerts: notImplemented(),
    listIncidents: notImplemented(),
    listIncidentsPage: notImplemented(),
    getIncident: notImplemented(),
    createIncident: notImplemented(),
    updateIncident: notImplemented(),
    acknowledgeIncident: notImplemented(),
    resolveIncident: notImplemented(),
    reopenIncident: notImplemented(),
    listTimeline: notImplemented(),
    listEscalations: notImplemented(),
    addNote: notImplemented(),
    listPublicUpdates: vi.fn().mockResolvedValue([]),
    addPublicUpdate: notImplemented(),
    setIncidentWatchers: notImplemented(),
    setIncidentTags: notImplemented(),
    setIncidentOwner: notImplemented(),
    listActionItems: notImplemented(),
    createActionItem: notImplemented(),
    updateActionItem: notImplemented(),
    deleteActionItem: notImplemented(),
    getIncidentPostmortem: notImplemented(),
    createPostmortem: notImplemented(),
    updatePostmortem: notImplemented(),
    submitPostmortem: notImplemented(),
    returnPostmortem: notImplemented(),
    publishPostmortem: notImplemented(),
    getSlo: notImplemented(),
    listMaintenance: notImplemented(),
    createMaintenance: notImplemented(),
    updateMaintenance: notImplemented(),
    cancelMaintenance: notImplemented(),
    listWebhooks: notImplemented(),
    getWebhook: notImplemented(),
    createWebhook: notImplemented(),
    updateWebhook: notImplemented(),
    deleteWebhook: notImplemented(),
    pauseWebhook: notImplemented(),
    resumeWebhook: notImplemented(),
    listWebhookDeliveries: notImplemented(),
    redeliverWebhook: notImplemented(),
    pingWebhook: notImplemented(),
    listChannels: notImplemented(),
    createChannel: notImplemented(),
    updateChannel: notImplemented(),
    deleteChannel: notImplemented(),
    getResponseTimes: notImplemented(),
    getVolume: notImplemented(),
    getPublicStatus: notImplemented(),
    getPublicIncidents: notImplemented(),
    getPublicUptime: notImplemented(),
    ...overrides,
  };
}

export function makeService(overrides: Partial<Service> = {}): Service {
  return { id: 1, name: 'api', owner_team: 'platform', priority: 3, slo_target: 99.9, escalation_timeout_minutes: 15, archived_at: null, ...overrides };
}

export function makeRotation(overrides: Partial<ServiceRotation> = {}): ServiceRotation {
  return {
    people: [
      { name: 'Ada', email: 'ada@example.com' },
      { name: 'Grace', email: 'grace@example.com' },
      { name: 'Linus', email: 'linus@example.com' },
    ],
    handover_weekday: 'monday',
    start_date: '2026-11-02',
    ...overrides,
  };
}

export function makeServiceStats(overrides: Partial<ServiceStats> = {}): ServiceStats {
  return {
    service_id: 1,
    open: { total: 3, by_severity: { SEV1: 0, SEV2: 1, SEV3: 2, SEV4: 0 } },
    created: { last_7_days: 4, last_30_days: 9 },
    last_resolved: { id: 7, resolved_at: '2026-12-01T10:00:00.000Z' },
    last_incident_at: '2026-12-01T09:00:00.000Z',
    last_incident: { id: 9, status: 'resolved', created_at: '2026-12-01T09:00:00.000Z' },
    ...overrides,
  };
}

export function makeOnCall(overrides: Partial<ServiceOnCall> = {}): ServiceOnCall {
  return {
    service_id: 1,
    person: { name: 'Grace', email: 'grace@example.com' },
    shift_start: '2026-11-23',
    shift_end: '2026-11-30',
    ...overrides,
  };
}

export function makeIncident(overrides: Partial<Incident> = {}): Incident {
  return {
    id: 1,
    service_id: 1,
    title: 'Something broke',
    severity: 'SEV2',
    status: 'triggered',
    created_at: '2026-01-01T10:00:00.000Z',
    acknowledged_at: null,
    resolved_at: null,
    responder: null,
    owner_name: null,
    owner_email: null,
    tags: [],
    watchers: [],
    ...overrides,
  };
}

export function makeActionItem(overrides: Partial<ActionItem> = {}): ActionItem {
  return {
    id: 1,
    postmortem_id: 3,
    title: 'Add alert',
    owner_email: 'ada@example.com',
    due_date: '2026-12-01',
    status: 'open',
    created_at: '2026-11-01T10:00:00.000Z',
    updated_at: '2026-11-01T10:00:00.000Z',
    completed_at: null,
    incident_id: 7,
    service_id: 2,
    service_name: 'db',
    overdue: false,
    ...overrides,
  };
}

export function makePostmortem(overrides: Partial<Postmortem> = {}): Postmortem {
  return {
    id: 10,
    incident_id: 1,
    summary: '',
    impact: '',
    root_cause: '',
    timeline: [{ at: '2026-01-01T10:00:00.000Z', kind: 'note', text: 'first entry' }],
    state: 'draft',
    created_at: '2026-01-01T12:00:00.000Z',
    updated_at: '2026-01-01T12:00:00.000Z',
    published_at: null,
    ...overrides,
  };
}

export function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

export function makeTestQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } } });
}

export function renderWithProviders(
  ui: ReactNode,
  { route = '/', client, queryClient = makeTestQueryClient() }: { route?: InitialEntry; client: ApiClient; queryClient?: QueryClient },
) {
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ApiProvider client={client}>
          <TimeZoneProvider>
            <MemoryRouter initialEntries={[route]}>
              {ui}
              <LocationDisplay />
            </MemoryRouter>
          </TimeZoneProvider>
        </ApiProvider>
      </QueryClientProvider>,
    ),
  };
}

export function makeSlo(overrides: Partial<SloReport> = {}): SloReport {
  return {
    service_id: 1,
    service_name: 'api',
    window_days: 30,
    slo_target: 99.9,
    availability_percent: 99.95,
    error_budget: { total_seconds: 2592, used_seconds: 1092, remaining_seconds: 1500 },
    burn_rate: { '1h': 1.5, '6h': 0.5 },
    alert: null,
    ...overrides,
  };
}

export function makeAlert(overrides: Partial<ServiceBudgetAlert> = {}): ServiceBudgetAlert {
  return {
    id: 1,
    service_id: 1,
    triggered_at: '2026-12-01T10:00:00.000Z',
    resolved_at: null,
    burn_rate_1h: 14.4,
    threshold: 14.4,
    ...overrides,
  };
}

export function makeMaintenance(overrides: Partial<MaintenanceWindow> = {}): MaintenanceWindow {
  return {
    id: 1,
    service_id: 1,
    title: 'DB upgrade',
    description: '',
    starts_at: '2026-12-01T02:00:00.000Z',
    ends_at: '2026-12-01T04:00:00.000Z',
    canceled_at: null,
    created_at: '2026-11-30T10:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
    state: 'scheduled',
    ...overrides,
  };
}

export function makePublicService(overrides: Partial<PublicService> = {}): PublicService {
  return { id: 1, name: 'api', status: 'operational', active_maintenance: null, next_maintenance: null, ...overrides };
}

export function makePublicIncident(overrides: Partial<PublicIncident> = {}): PublicIncident {
  return {
    id: 1,
    service_id: 1,
    service_name: 'api',
    title: 'Elevated errors',
    status: 'investigating',
    started_at: '2026-11-30T09:00:00.000Z',
    updates: [{ status: 'investigating', message: 'Looking into it', created_at: '2026-11-30T09:05:00.000Z' }],
    ...overrides,
  };
}

export function makeUptime(serviceId = 1, pctByDay: Record<number, number> = {}, name = 'api', length = 90): PublicServiceUptime {
  const start = Date.UTC(2026, 8, 2); // 90 days ending 2026-11-30
  const days = Array.from({ length }, (_, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    uptime_percent: pctByDay[i] ?? 100,
  }));
  return { id: serviceId, name, days };
}

export function makeWebhook(overrides: Partial<WebhookSubscription> = {}): WebhookSubscription {
  return {
    id: 1,
    url: 'https://example.com/hook',
    event_types: ['incident.created'],
    service_id: null,
    paused: false,
    description: '',
    secret_set: true,
    created_at: '2026-11-30T10:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
    ...overrides,
  };
}

export function makeAttempt(overrides: Partial<WebhookAttempt> = {}): WebhookAttempt {
  return {
    id: 1,
    attempt: 1,
    started_at: '2026-11-30T10:00:00.000Z',
    duration_ms: 120,
    status_code: 200,
    error: null,
    succeeded: true,
    ...overrides,
  };
}

export function makeDelivery(overrides: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    id: 1,
    event_id: 5,
    subscription_id: 1,
    status: 'succeeded',
    attempt_count: 1,
    next_attempt_at: null,
    created_at: '2026-11-30T10:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
    event: { id: 5, type: 'incident.created', created_at: '2026-11-30T10:00:00.000Z' },
    attempts: [],
    ...overrides,
  };
}

export function makeResponseTimes(overrides: Partial<ResponseTimesReport> = {}): ResponseTimesReport {
  return {
    from: '2026-11-01T00:00:00.000Z',
    to: '2026-11-30T23:59:59.999Z',
    services: [
      {
        service_id: 1,
        service_name: 'api',
        owner_team: 'platform',
        incident_count: 4,
        mtta: { count: 4, median_seconds: 750, p90_seconds: 3900 },
        mttr: { count: 3, median_seconds: 3600, p90_seconds: null },
      },
    ],
    teams: [
      {
        team: 'platform',
        incident_count: 4,
        mtta: { count: 4, median_seconds: 90, p90_seconds: 120 },
        mttr: { count: 3, median_seconds: null, p90_seconds: null },
      },
    ],
    ...overrides,
  };
}

export function makeVolume(overrides: Partial<VolumeReport> = {}): VolumeReport {
  return {
    from: '2026-11-01T00:00:00.000Z',
    to: '2026-11-30T23:59:59.999Z',
    weeks: [
      { week_start: '2026-11-02', total: 4, by_severity: { SEV1: 3, SEV2: 1, SEV3: 0, SEV4: 0 } },
      { week_start: '2026-11-09', total: 2, by_severity: { SEV1: 0, SEV2: 0, SEV3: 1, SEV4: 1 } },
    ],
    ...overrides,
  };
}

export function makeChannel(overrides: Partial<EmailChannel> = {}): EmailChannel {
  return { id: 1, team: 'platform', kind: 'email', name: '', address: 'oncall@example.com', created_at: '2026-11-30T10:00:00.000Z', updated_at: '2026-11-30T10:00:00.000Z', ...overrides };
}

export function makeSlackChannel(overrides: Partial<SlackChannel> = {}): SlackChannel {
  return { id: 2, team: 'platform', kind: 'slack', name: '#oncall', webhook_url_set: true, created_at: '2026-11-30T10:00:00.000Z', updated_at: '2026-11-30T10:00:00.000Z', ...overrides };
}

export type { Channel };
