import type { Channel, ChannelKind, DeliveryStatus, WebhookDelivery, WebhookPingResult, ActionItem, ActionItemStatus, Escalation, Incident, IncidentStatus, MaintenanceWindow, Postmortem, PublicIncident, PublicIncidentStatus, PublicStatus, PublicUpdate, PublicUptime, ResponseTimesReport, VolumeReport, Service, ServiceOnCall, ServiceBudgetAlert, ServiceRotation, ServiceStats, Severity, SloReport, TimelineEntry, WebhookEventType, WebhookSubscription, WebhookSubscriptionWithSecret } from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly issues: ApiIssue[];

  constructor(status: number, message: string, issues: ApiIssue[] = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.issues = issues;
  }
}

export interface ApiIssue {
  path: (string | number)[];
  message: string;
}

export interface IncidentFilters {
  service_id?: number;
  status?: IncidentStatus | '';
  severity?: Severity | '';
  owner?: string;
  /** Exact responder name, case-insensitive; the API rejects it together with `unassigned`. */
  responder?: string;
  tag?: string[];
  /** Case-insensitive substring of the title, 1 to 200 characters after trimming. */
  q?: string;
  /** Also list incidents resolved more than 30 days ago; the API hides them by default. */
  include_old?: boolean;
  /** Only incidents with no responder. */
  unassigned?: boolean;
  /** Created-time order; the API defaults to newest first (`desc`). */
  order?: 'asc' | 'desc';
  /** Only incidents created at or after this time (ISO-8601 with offset, inclusive). */
  created_after?: string;
  /** Only incidents created at or before this time (ISO-8601 with offset, inclusive). */
  created_before?: string;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
  /** Incidents matching the filters before paging, from `X-Total-Count`; null when absent or malformed. */
  total: number | null;
}

export interface IncidentPageOptions extends IncidentFilters {
  limit?: number;
  cursor?: string;
}

export interface ActionItemFilters {
  overdue?: boolean;
  status?: ActionItemStatus | '';
  owner?: string;
  service_id?: number;
  team?: string;
}

export interface ActionItemInput {
  title: string;
  owner_email: string;
  due_date: string;
}

export interface ActionItemPatch {
  status?: ActionItemStatus;
}

export interface IncidentInput {
  service_id: number;
  title: string;
  severity: Severity;
}

/** `POST /incidents` response: SEV1/SEV2 on a service in planned maintenance is stored as SEV3, and this names the requested severity. */
export type CreatedIncident = Incident & { severity_capped_from: Severity | null };

export interface NoteInput {
  body: string;
  author?: string;
}

export interface PublicUpdateInput {
  status: PublicIncidentStatus;
  message: string;
}

export interface PostmortemEdit {
  summary?: string;
  impact?: string;
  root_cause?: string;
}

export interface MaintenanceInput {
  title: string;
  description?: string;
  starts_at: string;
  ends_at: string;
}

export type MaintenancePatch = Partial<MaintenanceInput>;

export interface WebhookInput {
  url: string;
  event_types: WebhookEventType[];
  service_id?: number | null;
  description?: string;
  secret?: string;
}

export type WebhookPatch = Partial<WebhookInput> & { paused?: boolean };

export interface DeliveryFilters {
  status?: DeliveryStatus;
  event_type?: WebhookEventType | 'webhook.ping';
  before?: number;
}

export type ChannelInput =
  | { kind: 'email'; address: string; name?: string }
  | { kind: 'slack'; webhook_url: string; name?: string };

export type ChannelPatch = { name: string };

export interface ChannelFilters {
  kind?: ChannelKind;
}

export interface ReportFilters {
  from?: string;
  to?: string;
  team?: string;
  service_id?: string;
  include_loadtest?: string;
}

function reportQuery(filters: ReportFilters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function incidentsCsvUrl(from: string, to: string, team?: string, serviceId?: string, baseUrl = '/api', includeLoadtest = false, severities: readonly Severity[] = []): string {
  const filters: ReportFilters = { from, to, team, service_id: serviceId };
  if (includeLoadtest) filters.include_loadtest = 'true';
  const params = new URLSearchParams(reportQuery(filters));
  // Repeated param, in SEV1..SEV4 order so the URL does not depend on tick order; none means all.
  for (const sev of ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const) {
    if (severities.includes(sev)) params.append('severity', sev);
  }
  const qs = params.toString();
  return `${baseUrl}/reports/incidents.csv${qs ? `?${qs}` : ''}`;
}

export function incidentExportMarkdownUrl(id: number, baseUrl = '/api'): string {
  return `${baseUrl}/incidents/${id}/export?format=md`;
}

export interface ServiceInput {
  name: string;
  owner_team: string;
}

export interface ServicePatch {
  name?: string;
  owner_team?: string;
  priority?: number;
  slo_target?: number;
  escalation_timeout_minutes?: number;
}

export interface IncidentPatch {
  title?: string;
  severity?: Severity;
  /** Trimmed name, 1 to 100 characters; null unassigns. */
  responder?: string | null;
}

export interface ApiClient {
  listServices(options?: { archived?: boolean; q?: string }): Promise<Service[]>;
  getService(id: number): Promise<Service>;
  createService(input: ServiceInput): Promise<Service>;
  updateService(id: number, patch: ServicePatch): Promise<Service>;
  archiveService(id: number): Promise<Service>;
  unarchiveService(id: number): Promise<Service>;
  deleteService(id: number): Promise<void>;
  getServiceRotation(id: number): Promise<ServiceRotation>;
  getServiceOnCall(id: number): Promise<ServiceOnCall>;
  getServiceStats(id: number): Promise<ServiceStats>;
  getServiceSlo(id: number): Promise<SloReport>;
  /** The service's incidents, newest first; `limit` keeps only the newest N. */
  listServiceIncidents(id: number, options?: { limit?: number }): Promise<Incident[]>;
  /** The service's budget alerts, newest first; `limit` keeps only the newest N. */
  listServiceAlerts(id: number, options?: { limit?: number }): Promise<ServiceBudgetAlert[]>;
  listIncidents(filters?: IncidentFilters): Promise<Incident[]>;
  /** One page, newest first unless `order: 'asc'`; pass the previous page's `next_cursor` (and the same filters) for the next. */
  listIncidentsPage(options?: IncidentPageOptions): Promise<Page<Incident>>;
  getIncident(id: number): Promise<Incident>;
  createIncident(input: IncidentInput): Promise<CreatedIncident>;
  updateIncident(id: number, patch: IncidentPatch): Promise<Incident>;
  acknowledgeIncident(id: number, input?: { note?: string }): Promise<Incident>;
  resolveIncident(id: number): Promise<Incident>;
  reopenIncident(id: number, input?: { note?: string }): Promise<Incident>;
  listTimeline(id: number): Promise<TimelineEntry[]>;
  listEscalations(id: number): Promise<Escalation[]>;
  addNote(id: number, input: NoteInput): Promise<TimelineEntry>;
  listPublicUpdates(id: number): Promise<PublicUpdate[]>;
  addPublicUpdate(id: number, input: PublicUpdateInput): Promise<PublicUpdate>;
  setIncidentWatchers(id: number, watchers: string[]): Promise<Incident>;
  setIncidentTags(id: number, tags: string[]): Promise<Incident>;
  setIncidentOwner(id: number, owner: { name: string; email: string } | null): Promise<Incident>;
  listActionItems(filters?: ActionItemFilters): Promise<ActionItem[]>;
  createActionItem(postmortemId: number, input: ActionItemInput): Promise<ActionItem>;
  updateActionItem(id: number, patch: ActionItemPatch): Promise<ActionItem>;
  deleteActionItem(id: number): Promise<void>;
  getIncidentPostmortem(incidentId: number): Promise<Postmortem>;
  createPostmortem(incidentId: number): Promise<Postmortem>;
  updatePostmortem(id: number, input: PostmortemEdit): Promise<Postmortem>;
  submitPostmortem(id: number): Promise<Postmortem>;
  returnPostmortem(id: number): Promise<Postmortem>;
  publishPostmortem(id: number): Promise<Postmortem>;
  getSlo(options?: { team?: string }): Promise<SloReport[]>;
  listMaintenance(serviceId: number): Promise<MaintenanceWindow[]>;
  createMaintenance(serviceId: number, input: MaintenanceInput): Promise<MaintenanceWindow>;
  updateMaintenance(id: number, patch: MaintenancePatch): Promise<MaintenanceWindow>;
  cancelMaintenance(id: number): Promise<MaintenanceWindow>;
  listWebhooks(): Promise<WebhookSubscription[]>;
  getWebhook(id: number): Promise<WebhookSubscription>;
  createWebhook(input: WebhookInput): Promise<WebhookSubscriptionWithSecret>;
  updateWebhook(id: number, patch: WebhookPatch): Promise<WebhookSubscription>;
  deleteWebhook(id: number): Promise<void>;
  pauseWebhook(id: number): Promise<WebhookSubscription>;
  resumeWebhook(id: number): Promise<WebhookSubscription>;
  listWebhookDeliveries(id: number, filters?: DeliveryFilters): Promise<WebhookDelivery[]>;
  redeliverWebhook(id: number, deliveryId: number): Promise<WebhookDelivery>;
  pingWebhook(id: number): Promise<WebhookPingResult>;
  listChannels(team: string, filters?: ChannelFilters): Promise<Channel[]>;
  createChannel(team: string, input: ChannelInput): Promise<Channel>;
  updateChannel(team: string, id: number, patch: ChannelPatch): Promise<Channel>;
  deleteChannel(team: string, id: number): Promise<void>;
  getResponseTimes(filters?: ReportFilters): Promise<ResponseTimesReport>;
  getVolume(filters?: ReportFilters): Promise<VolumeReport>;
  getPublicStatus(): Promise<PublicStatus>;
  getPublicIncidents(): Promise<PublicIncident[]>;
  getPublicUptime(days?: number): Promise<PublicUptime>;
}

export interface ClientOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
}

function parseIssues(data: unknown): ApiIssue[] {
  if (typeof data !== 'object' || data === null || !('issues' in data) || !Array.isArray(data.issues)) return [];
  return data.issues.flatMap((issue: unknown): ApiIssue[] => {
    if (typeof issue !== 'object' || issue === null || !('message' in issue) || typeof issue.message !== 'string') return [];
    const path = 'path' in issue && Array.isArray(issue.path) ? issue.path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number') : [];
    return [{ path, message: issue.message }];
  });
}

async function errorDetails(res: Response): Promise<{ message: string; issues: ApiIssue[] }> {
  try {
    const data: unknown = await res.json();
    if (typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string') {
      const issues = parseIssues(data);
      if (issues.length > 0) return { message: `${data.error}: ${issues.map((i) => i.message).join('; ')}`, issues };
      return { message: data.error, issues };
    }
  } catch {
    // body was not JSON; fall through
  }
  return { message: res.statusText || `Request failed with status ${res.status}`, issues: [] };
}

export function createApiClient(options: ClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? '/api';
  const doFetch = options.fetch ?? ((...args) => globalThis.fetch(...args));

  async function requestWithResponse<T>(path: string, init?: RequestInit): Promise<{ body: T; res: Response }> {
    const res = await doFetch(`${baseUrl}${path}`, init);
    if (!res.ok) {
      const { message, issues } = await errorDetails(res);
      throw new ApiError(res.status, message, issues);
    }
    if (res.status === 204) return { body: undefined as T, res };
    return { body: (await res.json()) as T, res };
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    return (await requestWithResponse<T>(path, init)).body;
  }

  return {
    listServices: (options) => {
      const params = new URLSearchParams();
      if (options?.archived) params.set('archived', 'true');
      if (options?.q) params.set('q', options.q);
      const qs = params.toString();
      return request<Service[]>(qs ? `/services?${qs}` : '/services');
    },
    getService: (id) => request<Service>(`/services/${id}`),
    createService: (input) =>
      request<Service>('/services', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    updateService: (id, patch) =>
      request<Service>(`/services/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    archiveService: (id) => request<Service>(`/services/${id}/archive`, { method: 'POST' }),
    unarchiveService: (id) => request<Service>(`/services/${id}/unarchive`, { method: 'POST' }),
    deleteService: (id) => request<void>(`/services/${id}`, { method: 'DELETE' }),
    getServiceRotation: (id) => request<ServiceRotation>(`/services/${id}/rotation`),
    getServiceOnCall: (id) => request<ServiceOnCall>(`/services/${id}/on-call`),
    getServiceStats: (id) => request<ServiceStats>(`/services/${id}/stats`),
    getServiceSlo: (id) => request<SloReport>(`/services/${id}/slo`),
    listServiceIncidents: (id, { limit } = {}) =>
      request<Incident[]>(limit === undefined ? `/services/${id}/incidents` : `/services/${id}/incidents?limit=${limit}`),
    listServiceAlerts: (id, { limit } = {}) =>
      request<ServiceBudgetAlert[]>(limit === undefined ? `/services/${id}/alerts` : `/services/${id}/alerts?limit=${limit}`),
    listIncidents: (filters = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (key === 'tag' || key === 'include_old' || key === 'unassigned') continue;
        if (value !== undefined && value !== '') params.set(key, String(value));
      }
      for (const t of filters.tag ?? []) params.append('tag', t);
      if (filters.include_old) params.set('include_old', 'true');
      if (filters.unassigned) params.set('unassigned', 'true');
      const qs = params.toString();
      return request<Incident[]>(qs ? `/incidents?${qs}` : '/incidents');
    },
    listIncidentsPage: async (options = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(options)) {
        if (key === 'tag' || key === 'include_old' || key === 'unassigned') continue;
        if (value !== undefined && value !== '') params.set(key, String(value));
      }
      for (const t of options.tag ?? []) params.append('tag', t);
      if (options.include_old) params.set('include_old', 'true');
      if (options.unassigned) params.set('unassigned', 'true');
      params.set('paged', 'true');
      const { body, res } = await requestWithResponse<Omit<Page<Incident>, 'total'>>(`/incidents?${params.toString()}`);
      const header = res.headers.get('X-Total-Count');
      return { ...body, total: header !== null && /^\d+$/.test(header) ? Number(header) : null };
    },
    getIncident: (id) => request<Incident>(`/incidents/${id}`),
    acknowledgeIncident: (id, input) =>
      request<Incident>(
        `/incidents/${id}/acknowledge`,
        input?.note === undefined
          ? { method: 'POST' }
          : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: input.note }) },
      ),
    resolveIncident: (id) => request<Incident>(`/incidents/${id}/resolve`, { method: 'POST' }),
    reopenIncident: (id, input) =>
      request<Incident>(
        `/incidents/${id}/reopen`,
        input?.note === undefined
          ? { method: 'POST' }
          : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: input.note }) },
      ),
    createIncident: (input) =>
      request<CreatedIncident>('/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    updateIncident: (id, patch) =>
      request<Incident>(`/incidents/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    listTimeline: (id) => request<TimelineEntry[]>(`/incidents/${id}/timeline`),
    listEscalations: (id) => request<Escalation[]>(`/incidents/${id}/escalations`),
    getSlo: (options) => {
      if (options?.team) {
        return request<SloReport[]>('/slo?' + new URLSearchParams({ team: options.team }).toString());
      }
      return request<SloReport[]>('/slo');
    },
    getResponseTimes: (filters = {}) => request<ResponseTimesReport>(`/reports/response-times${reportQuery(filters)}`),
    getVolume: (filters = {}) => request<VolumeReport>(`/reports/volume${reportQuery(filters)}`),
    getPublicStatus: () => request<PublicStatus>('/public/status'),
    getPublicIncidents: () => request<PublicIncident[]>('/public/incidents'),
    getPublicUptime: (days) => request<PublicUptime>(days === undefined ? '/public/uptime' : `/public/uptime?days=${days}`),
    addNote: (id, input) =>
      request<TimelineEntry>(`/incidents/${id}/timeline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    listPublicUpdates: (id) => request<PublicUpdate[]>(`/incidents/${id}/public-updates`),
    addPublicUpdate: (id, input) =>
      request<PublicUpdate>(`/incidents/${id}/public-updates`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    setIncidentWatchers: (id, watchers) =>
      request<Incident>(`/incidents/${id}/watchers`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchers }),
      }),
    setIncidentTags: (id, tags) =>
      request<Incident>(`/incidents/${id}/tags`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags }),
      }),
    setIncidentOwner: (id, owner) =>
      request<Incident>(`/incidents/${id}/owner`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(owner),
      }),
    listActionItems: (filters = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value === undefined || value === '' || value === false) continue;
        params.set(key, String(value));
      }
      const qs = params.toString();
      return request<ActionItem[]>(qs ? `/action-items?${qs}` : '/action-items');
    },
    createActionItem: (postmortemId, input) =>
      request<ActionItem>(`/postmortems/${postmortemId}/action-items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    updateActionItem: (id, patch) =>
      request<ActionItem>(`/action-items/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    deleteActionItem: (id) => request<void>(`/action-items/${id}`, { method: 'DELETE' }),
    getIncidentPostmortem: (incidentId) => request<Postmortem>(`/incidents/${incidentId}/postmortem`),
    createPostmortem: (incidentId) => request<Postmortem>(`/incidents/${incidentId}/postmortem`, { method: 'POST' }),
    updatePostmortem: (id, input) =>
      request<Postmortem>(`/postmortems/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    submitPostmortem: (id) => request<Postmortem>(`/postmortems/${id}/submit`, { method: 'POST' }),
    returnPostmortem: (id) => request<Postmortem>(`/postmortems/${id}/return`, { method: 'POST' }),
    publishPostmortem: (id) => request<Postmortem>(`/postmortems/${id}/publish`, { method: 'POST' }),
    listMaintenance: (serviceId) => request<MaintenanceWindow[]>(`/services/${serviceId}/maintenance`),
    createMaintenance: (serviceId, input) =>
      request<MaintenanceWindow>(`/services/${serviceId}/maintenance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    updateMaintenance: (id, patch) =>
      request<MaintenanceWindow>(`/maintenance/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    cancelMaintenance: (id) => request<MaintenanceWindow>(`/maintenance/${id}/cancel`, { method: 'POST' }),
    listChannels: (team, filters = {}) => {
      const params = new URLSearchParams();
      if (filters.kind !== undefined) params.set('kind', filters.kind);
      const qs = params.toString();
      return request<Channel[]>(qs ? `/teams/${encodeURIComponent(team)}/channels?${qs}` : `/teams/${encodeURIComponent(team)}/channels`);
    },
    createChannel: (team, input) =>
      request<Channel>(`/teams/${encodeURIComponent(team)}/channels`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    updateChannel: (team, id, patch) =>
      request<Channel>(`/teams/${encodeURIComponent(team)}/channels/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    deleteChannel: (team, id) => request<void>(`/teams/${encodeURIComponent(team)}/channels/${id}`, { method: 'DELETE' }),
    listWebhooks: () => request<WebhookSubscription[]>('/webhooks'),
    getWebhook: (id) => request<WebhookSubscription>(`/webhooks/${id}`),
    createWebhook: (input) =>
      request<WebhookSubscriptionWithSecret>('/webhooks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    updateWebhook: (id, patch) =>
      request<WebhookSubscription>(`/webhooks/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    deleteWebhook: (id) => request<void>(`/webhooks/${id}`, { method: 'DELETE' }),
    pauseWebhook: (id) => request<WebhookSubscription>(`/webhooks/${id}/pause`, { method: 'POST' }),
    resumeWebhook: (id) => request<WebhookSubscription>(`/webhooks/${id}/resume`, { method: 'POST' }),
    listWebhookDeliveries: (id, filters = {}) => {
      const params = new URLSearchParams();
      if (filters.status !== undefined) params.set('status', filters.status);
      if (filters.event_type !== undefined) params.set('event_type', filters.event_type);
      if (filters.before !== undefined) params.set('before', String(filters.before));
      const qs = params.toString();
      return request<WebhookDelivery[]>(qs ? `/webhooks/${id}/deliveries?${qs}` : `/webhooks/${id}/deliveries`);
    },
    redeliverWebhook: (id, deliveryId) => request<WebhookDelivery>(`/webhooks/${id}/deliveries/${deliveryId}/redeliver`, { method: 'POST' }),
    pingWebhook: (id) => request<WebhookPingResult>(`/webhooks/${id}/ping`, { method: 'POST' }),
  };
}
