import { ApiError, TimeoutError } from './errors.js';
import type { ActionItem, ActionItemListItem, BudgetAlert, Channel, Escalation, Incident, IncidentExport, IncidentStatus, MaintenanceOverlapFilters, MaintenanceState, MaintenanceWindow, OncallRotation, Postmortem, PostmortemState, PublicStatus, PublicUptime, Service, ServiceOnCall, ServiceStats, Severity, TagCount, TeamNextOnCall, TeamOnCall, SloReport, TimelineEntry, TimelineKind, WeeklyReport, DeliveryStatus, WebhookCreated, WebhookDelivery, WebhookEventType, WebhookPingResult, WebhookSubscription } from './types.js';

export { ApiError };

export interface IncidentFilters {
  service_id?: number;
  status?: IncidentStatus | '';
  severity?: Severity[];
  owner?: string;
  responder?: string;
  unassigned?: boolean;
  tag?: string[];
  created_after?: string;
  created_before?: string;
  q?: string;
  /** Stop paging once this many incidents are fetched (not sent to the API). */
  max?: number;
}

export interface MaintenanceFilters {
  service_id?: number;
  state?: MaintenanceState;
}

export interface MaintenanceInput {
  title: string;
  starts_at: string;
  ends_at: string;
  description?: string;
}

export type ServiceUpdate = { name?: string; owner_team?: string; priority?: number; slo_target?: number; escalation_timeout_minutes?: number };
export type IncidentPatch = { title?: string; severity?: Severity; responder?: string | null };
export type MaintenancePatch = Partial<MaintenanceInput>;

export interface WebhookFilters {
  service_id?: number;
  paused?: boolean;
}

export interface WebhookDeliveryFilters {
  status?: DeliveryStatus;
  event_type?: string;
  since?: string;
  limit?: number;
}

export interface WebhookInput {
  url: string;
  event_types: WebhookEventType[];
  service_id?: number;
  description?: string;
  secret?: string;
}

export type WebhookPatch = { url?: string; event_types?: WebhookEventType[]; service_id?: number | null; description?: string };

export type ChannelInput =
  | { kind: 'email'; address: string; name?: string }
  | { kind: 'slack'; webhook_url: string; name?: string };

export interface ReportFilters {
  from: string;
  to: string;
  team?: string;
  service_id?: number;
  severity?: string[];
  status?: string[];
}

export interface WeeklyReportFilters {
  from?: string;
  to?: string;
  week?: string;
  team?: string;
  service_id?: number;
  include_loadtest?: boolean;
}

export interface SloFilters {
  team?: string;
}

export interface NoteInput {
  body: string;
  author?: string;
}

export interface IncidentInput {
  service_id: number;
  title: string;
  severity: Severity;
  responder?: string;
  force_severity?: boolean;
}

export interface Client {
  /** Active services; with `archived: true` the API returns active and archived services together. */
  listServices(filters?: { archived?: boolean; ownerTeam?: string; q?: string; sort?: 'name' }): Promise<Service[]>;
  /** Action items across all postmortems, ordered by due date then id; the API returns every match when no limit is set. */
  listAllActionItems(filters?: { overdue?: boolean; owner?: string; serviceId?: number; team?: string; status?: 'open' | 'done' }): Promise<ActionItemListItem[]>;
  archiveService(id: number): Promise<Service>;
  unarchiveService(id: number): Promise<Service>;
  createService(input: { name: string; owner_team: string }): Promise<Service>;
  updateService(id: number, patch: ServiceUpdate): Promise<Service>;
  setActionItemStatus(id: number, status: 'open' | 'done'): Promise<ActionItem>;
  getServiceStats(id: number): Promise<ServiceStats>;
  getServiceOnCall(id: number): Promise<ServiceOnCall>;
  getTeamNextOnCall(team: string): Promise<TeamNextOnCall>;
  getAllOnCall(): Promise<TeamOnCall[]>;
  setOnCallRotation(team: string, input: { people: string[]; rotation_start: string }): Promise<OncallRotation>;
  getSlo(filters?: SloFilters): Promise<SloReport[]>;
  getServiceSlo(id: number): Promise<SloReport>;
  /** The service's budget alerts, open and resolved, newest first (the API default order). */
  getServiceAlerts(id: number): Promise<BudgetAlert[]>;
  getPublicStatus(): Promise<PublicStatus>;
  getPublicUptime(days?: number): Promise<PublicUptime>;
  /** Every matching incident (or the first `max`): follows `next_cursor` through the paged API, 200 rows a request. */
  listIncidents(filters?: IncidentFilters): Promise<Incident[]>;
  getIncident(id: number): Promise<Incident>;
  acknowledgeIncident(id: number, opts?: { note?: string; actor?: string }): Promise<Incident>;
  reopenIncident(id: number, opts?: { note?: string }): Promise<Incident>;
  resolveIncident(id: number, opts?: { note?: string; actor?: string }): Promise<Incident>;
  listTimeline(id: number, filters?: { kind?: TimelineKind }): Promise<TimelineEntry[]>;
  listEscalations(id: number): Promise<Escalation[]>;
  addNote(id: number, input: NoteInput): Promise<TimelineEntry>;
  setIncidentTags(id: number, tags: string[]): Promise<Incident>;
  patchIncidentTags(id: number, delta: { add?: string[]; remove?: string[] }): Promise<Incident>;
  setIncidentWatchers(id: number, watchers: string[]): Promise<Incident>;
  setIncidentOwner(id: number, owner: { name: string; email: string } | null): Promise<Incident>;
  createIncident(input: IncidentInput): Promise<Incident>;
  updateIncident(id: number, patch: IncidentPatch, opts?: { actor?: string }): Promise<Incident>;
  getIncidentPostmortem(incidentId: number): Promise<Postmortem>;
  createIncidentPostmortem(incidentId: number): Promise<Postmortem>;
  listPostmortems(filters?: { state?: PostmortemState }): Promise<Postmortem[]>;
  listActionItems(postmortemId: number): Promise<ActionItem[]>;
  listTags(): Promise<TagCount[]>;
  listMaintenance(filters?: MaintenanceFilters): Promise<MaintenanceWindow[]>;
  listMaintenanceOverlaps(filters: MaintenanceOverlapFilters): Promise<MaintenanceWindow[]>;
  createMaintenance(serviceId: number, input: MaintenanceInput): Promise<MaintenanceWindow>;
  editMaintenance(id: number, patch: MaintenancePatch): Promise<MaintenanceWindow>;
  cancelMaintenance(id: number): Promise<MaintenanceWindow>;
  listWebhooks(filters?: WebhookFilters): Promise<WebhookSubscription[]>;
  createWebhook(input: WebhookInput): Promise<WebhookCreated>;
  updateWebhook(id: number, patch: WebhookPatch): Promise<WebhookSubscription>;
  pauseWebhook(id: number): Promise<WebhookSubscription>;
  resumeWebhook(id: number): Promise<WebhookSubscription>;
  deleteWebhook(id: number): Promise<void>;
  listWebhookDeliveries(id: number, filters?: WebhookDeliveryFilters): Promise<WebhookDelivery[]>;
  redeliverWebhook(id: number, deliveryId: number): Promise<WebhookDelivery>;
  pingWebhook(id: number): Promise<WebhookPingResult>;
  listChannels(team: string, filters?: { kind?: 'email' | 'slack' }): Promise<Channel[]>;
  createChannel(team: string, input: ChannelInput): Promise<Channel>;
  deleteChannel(team: string, id: number): Promise<void>;
  renameChannel(team: string, id: number, name: string): Promise<Channel>;
  /** The incidents CSV exactly as the API sent it (a leading BOM is kept). */
  exportIncidentsCsv(filters: ReportFilters): Promise<string>;
  getWeeklyReport(filters?: WeeklyReportFilters): Promise<WeeklyReport>;
  /** One incident's export: the parsed document for json, the Markdown text as sent for md. */
  exportIncident(id: number, format: 'json'): Promise<IncidentExport>;
  exportIncident(id: number, format: 'md'): Promise<string>;
}

export interface ClientOptions {
  baseUrl: string;
  fetch: typeof fetch;
  /** Opt-in: on a 429, wait `Retry-After` seconds (1-60, 1 if absent) and retry up to `max` more times. */
  retry429?: { sleep: (ms: number) => Promise<void>; max: number };
}

/** `: path message` for the first validation issue of a 400, or ''. */
function issueDetail(data: object): string {
  if (!('issues' in data) || !Array.isArray(data.issues)) return '';
  const issue: unknown = data.issues[0];
  if (typeof issue !== 'object' || issue === null || !('message' in issue) || typeof issue.message !== 'string') return '';
  const path = 'path' in issue && Array.isArray(issue.path) ? issue.path.join('.') : '';
  return `: ${path ? `${path} ` : ''}${issue.message}`;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json();
    if (typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string') {
      return data.error + issueDetail(data);
    }
  } catch {
    // body was not JSON; fall through
  }
  return res.statusText || `Request failed with status ${res.status}`;
}

export function createClient({ baseUrl, fetch: doFetch, retry429 }: ClientOptions): Client {
  async function send(path: string, init?: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${baseUrl}${path}`, init);
      } catch (e) {
        if (e instanceof TimeoutError) throw e;
        const cause = e instanceof Error ? e.message : String(e);
        // Status 0 means no HTTP response was received.
        throw new ApiError(0, `cannot reach ${baseUrl}: ${cause}`);
      }
      if (res.status === 429 && retry429 !== undefined && attempt < retry429.max) {
        const seconds = Number(res.headers.get('retry-after'));
        const wait = Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds), 60) : 1;
        await retry429.sleep(wait * 1000);
        continue;
      }
      if (!res.ok) throw new ApiError(res.status, await errorMessage(res));
      return res;
    }
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await send(path, init);
    try {
      return (await res.json()) as T;
    } catch (e) {
      if (e instanceof TimeoutError) throw e;
      throw new ApiError(res.status, 'invalid JSON in response');
    }
  }

  async function requestText(path: string): Promise<string> {
    const res = await send(path);
    // res.text() would strip a leading BOM; keep the body byte for byte.
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
  }

  function exportIncident(id: number, format: 'json'): Promise<IncidentExport>;
  function exportIncident(id: number, format: 'md'): Promise<string>;
  function exportIncident(id: number, format: 'json' | 'md'): Promise<IncidentExport | string> {
    const path = `/incidents/${id}/export?format=${format}`;
    return format === 'md' ? requestText(path) : request<IncidentExport>(path);
  }

  return {
    exportIncident,
    exportIncidentsCsv: (filters) => {
      const params = new URLSearchParams({ from: filters.from, to: filters.to });
      if (filters.team !== undefined) params.set('team', filters.team);
      if (filters.service_id !== undefined) params.set('service_id', String(filters.service_id));
      for (const s of filters.severity ?? []) params.append('severity', s);
      for (const s of filters.status ?? []) params.append('status', s);
      return requestText(`/reports/incidents.csv?${params.toString()}`);
    },
    getWeeklyReport: (filters = {}) => {
      const params = new URLSearchParams();
      if (filters.from !== undefined) params.set('from', filters.from);
      if (filters.to !== undefined) params.set('to', filters.to);
      if (filters.week !== undefined) params.set('week', filters.week);
      if (filters.team !== undefined) params.set('team', filters.team);
      if (filters.service_id !== undefined) params.set('service_id', String(filters.service_id));
      if (filters.include_loadtest === true) params.set('include_loadtest', 'true');
      const qs = params.toString();
      return request<WeeklyReport>(qs ? `/reports/weekly?${qs}` : '/reports/weekly');
    },
    listServices: (filters = {}) => {
      const params = new URLSearchParams();
      if (filters.archived) params.set('archived', 'true');
      if (filters.ownerTeam !== undefined) params.set('owner_team', filters.ownerTeam);
      if (filters.q !== undefined) params.set('q', filters.q);
      if (filters.sort !== undefined) params.set('sort', filters.sort);
      const qs = params.toString();
      return request<Service[]>(qs ? `/services?${qs}` : '/services');
    },
    listAllActionItems: (filters = {}) => {
      const params = new URLSearchParams();
      if (filters.status !== undefined) params.set('status', filters.status);
      if (filters.overdue) params.set('overdue', 'true');
      if (filters.owner !== undefined) params.set('owner', filters.owner);
      if (filters.serviceId !== undefined) params.set('service_id', String(filters.serviceId));
      if (filters.team !== undefined) params.set('team', filters.team);
      const qs = params.toString();
      return request<ActionItemListItem[]>(qs ? `/action-items?${qs}` : '/action-items');
    },
    archiveService: (id) => request<Service>(`/services/${id}/archive`, { method: 'POST' }),
    unarchiveService: (id) => request<Service>(`/services/${id}/unarchive`, { method: 'POST' }),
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
    setActionItemStatus: (id, status) =>
      request<ActionItem>(`/action-items/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status }),
      }),
    getServiceStats: (id) => request<ServiceStats>(`/services/${id}/stats`),
    getServiceOnCall: (id) => request<ServiceOnCall>(`/services/${id}/on-call`),
    getAllOnCall: () => request<TeamOnCall[]>('/oncall'),
    getTeamNextOnCall: (team) => request<TeamNextOnCall>(`/oncall/${encodeURIComponent(team)}/next`),
    setOnCallRotation: (team, input) =>
      request<OncallRotation>(`/oncall/${encodeURIComponent(team)}/rotation`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    getSlo: (filters = {}) => {
      const params = new URLSearchParams();
      if (filters.team !== undefined) params.set('team', filters.team);
      const qs = params.toString();
      return request<SloReport[]>(qs ? `/slo?${qs}` : '/slo');
    },
    getServiceSlo: (id) => request<SloReport>(`/services/${id}/slo`),
    getServiceAlerts: (id) => request<BudgetAlert[]>(`/services/${id}/alerts`),
    getPublicStatus: () => request<PublicStatus>('/public/status'),
    getPublicUptime: (days) =>
      request<PublicUptime>(days === undefined ? '/public/uptime' : `/public/uptime?days=${days}`),
    listIncidents: async (filters = {}) => {
      const { max } = filters;
      const incidents: Incident[] = [];
      let cursor: string | null = null;
      do {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(filters)) {
          if (key === 'tag' || key === 'severity' || key === 'max') continue;
          if (value !== undefined && value !== '') params.set(key, String(value));
        }
        for (const t of filters.tag ?? []) params.append('tag', t);
        for (const s of filters.severity ?? []) params.append('severity', s);
        // The API hides incidents resolved over 30 days ago by default; the CLI lists everything.
        params.set('include_old', 'true');
        params.set('paged', 'true');
        params.set('limit', String(max === undefined ? 200 : Math.min(200, max - incidents.length)));
        if (cursor !== null) params.set('cursor', cursor);
        const page: { items: Incident[]; next_cursor: string | null } = await request(`/incidents?${params.toString()}`);
        incidents.push(...page.items);
        cursor = page.next_cursor;
        if (max !== undefined && incidents.length >= max) break;
      } while (cursor !== null);
      return max === undefined ? incidents : incidents.slice(0, max);
    },
    getIncident: (id) => request<Incident>(`/incidents/${id}`),
    acknowledgeIncident: (id, opts) => {
      const headers: Record<string, string> = {};
      if (opts?.actor !== undefined) headers['x-tidepool-user'] = opts.actor;
      if (opts?.note !== undefined) headers['content-type'] = 'application/json';
      const init: RequestInit = { method: 'POST' };
      if (Object.keys(headers).length > 0) init.headers = headers;
      if (opts?.note !== undefined) init.body = JSON.stringify({ note: opts.note });
      return request<Incident>(`/incidents/${id}/acknowledge`, init);
    },
    reopenIncident: (id, opts) =>
      request<Incident>(
        `/incidents/${id}/reopen`,
        opts?.note === undefined
          ? { method: 'POST' }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ note: opts.note }),
            },
      ),
    resolveIncident: (id, opts) => {
      const headers: Record<string, string> = {};
      if (opts?.actor !== undefined) headers['x-tidepool-user'] = opts.actor;
      if (opts?.note !== undefined) headers['content-type'] = 'application/json';
      const init: RequestInit = { method: 'POST' };
      if (Object.keys(headers).length > 0) init.headers = headers;
      if (opts?.note !== undefined) init.body = JSON.stringify({ note: opts.note });
      return request<Incident>(`/incidents/${id}/resolve`, init);
    },
    listTimeline: (id, filters = {}) => {
      const params = new URLSearchParams();
      if (filters.kind !== undefined) params.set('kind', filters.kind);
      const qs = params.toString();
      return request<TimelineEntry[]>(qs ? `/incidents/${id}/timeline?${qs}` : `/incidents/${id}/timeline`);
    },
    listEscalations: (id) => request<Escalation[]>(`/incidents/${id}/escalations`),
    getIncidentPostmortem: (id) => request<Postmortem>(`/incidents/${id}/postmortem`),
    createIncidentPostmortem: (id) => request<Postmortem>(`/incidents/${id}/postmortem`, { method: 'POST' }),
    listPostmortems: (filters = {}) => {
      const params = new URLSearchParams();
      if (filters.state !== undefined) params.set('state', filters.state);
      const qs = params.toString();
      return request<Postmortem[]>(qs ? `/postmortems?${qs}` : '/postmortems');
    },
    listActionItems: (id) => request<ActionItem[]>(`/postmortems/${id}/action-items`),
    listTags: () => request<TagCount[]>('/tags'),
    listMaintenance: (filters = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined) params.set(key, String(value));
      }
      const qs = params.toString();
      return request<MaintenanceWindow[]>(qs ? `/maintenance?${qs}` : '/maintenance');
    },
    listMaintenanceOverlaps: (filters) => {
      const params = new URLSearchParams();
      params.set('from', filters.from);
      params.set('to', filters.to);
      if (filters.service_id !== undefined) params.set('service_id', String(filters.service_id));
      return request<MaintenanceWindow[]>(`/maintenance/overlaps?${params.toString()}`);
    },
    createMaintenance: (serviceId, input) =>
      request<MaintenanceWindow>(`/services/${serviceId}/maintenance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    editMaintenance: (id, patch) =>
      request<MaintenanceWindow>(`/maintenance/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    cancelMaintenance: (id) => request<MaintenanceWindow>(`/maintenance/${id}/cancel`, { method: 'POST' }),
    listWebhooks: (filters = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined) params.set(key, String(value));
      }
      const qs = params.toString();
      return request<WebhookSubscription[]>(qs ? `/webhooks?${qs}` : '/webhooks');
    },
    createWebhook: (input) =>
      request<WebhookCreated>('/webhooks', {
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
    // DELETE answers 204 with no body, so request() (which parses JSON) does not fit.
    deleteChannel: async (team, id) => {
      await send(`/teams/${encodeURIComponent(team)}/channels/${id}`, { method: 'DELETE' });
    },
    renameChannel: (team, id, name) =>
      request<Channel>(`/teams/${encodeURIComponent(team)}/channels/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      }),
    pauseWebhook: (id) => request<WebhookSubscription>(`/webhooks/${id}/pause`, { method: 'POST' }),
    resumeWebhook: (id) => request<WebhookSubscription>(`/webhooks/${id}/resume`, { method: 'POST' }),
    deleteWebhook: async (id) => {
      await send(`/webhooks/${id}`, { method: 'DELETE' });
    },
    listWebhookDeliveries: (id, filters = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined) params.set(key, String(value));
      }
      const qs = params.toString();
      return request<WebhookDelivery[]>(qs ? `/webhooks/${id}/deliveries?${qs}` : `/webhooks/${id}/deliveries`);
    },
    pingWebhook: (id) => request<WebhookPingResult>(`/webhooks/${id}/ping`, { method: 'POST' }),
    redeliverWebhook: (id, deliveryId) =>
      request<WebhookDelivery>(`/webhooks/${id}/deliveries/${deliveryId}/redeliver`, { method: 'POST' }),
    createIncident: (input) =>
      request<Incident>('/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    addNote: (id, input) =>
      request<TimelineEntry>(`/incidents/${id}/timeline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    setIncidentTags: (id, tags) =>
      request<Incident>(`/incidents/${id}/tags`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags }),
      }),
    patchIncidentTags: (id, delta) =>
      request<Incident>(`/incidents/${id}/tags`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(delta),
      }),
    setIncidentWatchers: (id, watchers) =>
      request<Incident>(`/incidents/${id}/watchers`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchers }),
      }),
    updateIncident: (id, patch, opts) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (opts?.actor !== undefined) headers['x-tidepool-user'] = opts.actor;
      return request<Incident>(`/incidents/${id}`, { method: 'PATCH', headers, body: JSON.stringify(patch) });
    },
    setIncidentOwner: (id, owner) =>
      request<Incident>(`/incidents/${id}/owner`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(owner),
      }),
  };
}
