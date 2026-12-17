// These types mirror the API responses (copied from web/src/api/types.ts).
export type Severity = 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';
export type IncidentStatus = 'triggered' | 'acknowledged' | 'resolved';

export interface Service {
  id: number;
  name: string;
  owner_team: string;
  priority: number;
  escalation_timeout_minutes: number;
  slo_target: number;
  archived_at: string | null;
}

export interface ServiceStats {
  service_id: number;
  open: {
    total: number;
    by_severity: Record<Severity, number>;
  };
  created: {
    last_7_days: number;
    last_30_days: number;
  };
  last_resolved: { id: number; resolved_at: string } | null;
  last_incident_at: string | null;
}

export interface Incident {
  id: number;
  service_id: number;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  responder: string | null;
  resolved_by?: string | null;
  acknowledged_by?: string | null;
  owner_name: string | null;
  owner_email: string | null;
  tags: string[];
  watchers?: string[];
  severity_capped_from?: Severity | null;
}

export const TIMELINE_KINDS = ['note', 'status_change', 'escalation', 'notification'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export interface TimelineEntry {
  id: number;
  incident_id: number;
  kind: TimelineKind;
  body: string;
  author: string | null;
  created_at: string;
}

export interface Person {
  name: string;
  email: string;
}
export interface ServiceOnCall {
  service_id: number;
  person: Person;
  shift_start: string;
  shift_end: string;
}

export interface TeamNextOnCall {
  team: string;
  person: string;
  week_start: string;
  week_end: string;
}

export type TeamOnCall = TeamNextOnCall;

export interface OncallRotation {
  team: string;
  people: string[];
  rotation_start: string;
}

export interface Escalation {
  id: number;
  incident_id: number;
  from_name: string;
  to_name: string;
  to_email: string;
  created_at: string;
}

export interface SloAlert {
  id: number;
  triggered_at: string;
  burn_rate_1h: number | null;
  threshold: number;
}

/** A row of GET /services/:id/alerts, open or resolved. */
export interface BudgetAlert {
  id: number;
  service_id?: number;
  triggered_at: string;
  resolved_at: string | null;
  burn_rate_1h: number | null;
  threshold: number;
}

export interface SloReport {
  service_id: number;
  service_name: string;
  window_days: number;
  /** Percent, e.g. 99.9. */
  slo_target: number;
  /** Percent, e.g. 99.95. */
  availability_percent: number;
  error_budget: { total_seconds: number; used_seconds: number; remaining_seconds: number };
  /** `null` when the burn rate is undefined (a 100% target allows no errors). */
  burn_rate: { '1h': number | null; '6h': number | null };
  alert: SloAlert | null;
}

export type PostmortemState = 'draft' | 'in_review' | 'published';

export interface PostmortemTimelineEntry {
  at: string;
  kind: string;
  text: string;
}

export interface Postmortem {
  id: number;
  incident_id: number;
  summary: string;
  impact: string;
  root_cause: string;
  state: PostmortemState;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  timeline: PostmortemTimelineEntry[];
}

export interface ActionItem {
  id: number;
  postmortem_id: number;
  title: string;
  owner_email: string;
  due_date: string;
  status: 'open' | 'done';
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

/** A row of `GET /action-items`: an action item with its incident, service and computed overdue flag. */
export interface ActionItemListItem extends ActionItem {
  incident_id: number;
  service_id: number;
  service_name: string;
  overdue: boolean;
}

/** The JSON contract of `GET /incidents/:id/export`. */
export interface IncidentExport {
  version: 1;
  exported_at: string;
  incident: Incident;
  tags: string[];
  watchers: string[];
  timeline: TimelineEntry[];
  public_updates: Array<{ id: number; incident_id: number; status: string; message: string; created_at: string }>;
  escalations: Escalation[];
  postmortem: Postmortem | null;
  action_items: ActionItem[];
}

export type MaintenanceState = 'scheduled' | 'active' | 'completed' | 'canceled';

export interface MaintenanceWindow {
  id: number;
  service_id: number;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
  state: MaintenanceState;
}

export interface MaintenanceOverlapFilters {
  from: string;
  to: string;
  service_id?: number;
}

export type ServiceStatus = 'operational' | 'degraded' | 'outage' | 'maintenance';

export interface PublicMaintenance {
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
}

export interface PublicServiceStatus {
  id: number;
  name: string;
  status: ServiceStatus;
  active_maintenance: PublicMaintenance | null;
  next_maintenance: PublicMaintenance | null;
}

export interface PublicStatus {
  generated_at: string;
  services: PublicServiceStatus[];
}

export interface UptimeDay {
  /** UTC `YYYY-MM-DD`. */
  date: string;
  /** Percent, e.g. 99.95. */
  uptime_percent: number;
}

export interface PublicUptime {
  days: number;
  services: { id: number; name: string; days: UptimeDay[] }[];
}

export const WEBHOOK_EVENT_TYPES = [
  'incident.created',
  'incident.acknowledged',
  'incident.resolved',
  'incident.reopened',
  'incident.escalated',
  'budget.alert',
  'maintenance.started',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export interface WebhookSubscription {
  id: number;
  url: string;
  event_types: WebhookEventType[];
  service_id: number | null;
  paused: boolean;
  description: string;
  secret_set: true;
  created_at: string;
  updated_at: string;
}

/** The create response is the only one that carries the secret. */
export type WebhookCreated = WebhookSubscription & { secret: string };

export type DeliveryStatus = 'pending' | 'succeeded' | 'failed';

export interface WebhookAttempt {
  id: number;
  attempt: number;
  started_at: string;
  duration_ms: number;
  status_code: number | null;
  error: string | null;
  succeeded: boolean;
}

export interface WebhookDelivery {
  id: number;
  event_id: number;
  subscription_id: number;
  status: DeliveryStatus;
  attempt_count: number;
  next_attempt_at: string | null;
  created_at: string;
  updated_at: string;
  event: { id: number; type: WebhookEventType | 'webhook.ping'; created_at: string };
  attempts: WebhookAttempt[];
}

export interface WebhookPingResult {
  delivery: WebhookDelivery;
  attempt: WebhookAttempt;
}

export interface DurationStats {
  count: number;
  median_seconds: number | null;
  p90_seconds: number | null;
}

export interface WeeklyReport {
  from: string;
  to: string;
  team: string | null;
  response_times: {
    services: Array<{
      service_id: number;
      service_name: string;
      owner_team: string;
      incident_count: number;
      mtta: DurationStats;
      mttr: DurationStats;
    }>;
    teams: unknown[];
  };
  volume: { weeks: Array<{ week_start: string; total: number; by_severity: Record<Severity, number> }> };
  slo: Array<{
    service_id: number;
    service_name: string;
    owner_team: string;
    slo_target: number;
    availability_percent: number;
    budget_remaining_seconds: number;
  }>;
  action_items: {
    open_count: number;
    overdue_count: number;
    items: Array<{
      id: number;
      title: string;
      owner_email: string | null;
      due_date: string | null;
      overdue: boolean;
      incident_id: number;
      service_id: number;
      service_name: string;
    }>;
  };
}

export type ChannelKind = 'email' | 'slack';

/** The Slack webhook URL is never returned by the API; `webhook_url_set` stands in for it. */
export type Channel =
  | { id: number; team: string; kind: 'email'; name: string; address: string; created_at: string; updated_at: string }
  | { id: number; team: string; kind: 'slack'; name: string; webhook_url_set: true; created_at: string; updated_at: string };

export type TagCount = { tag: string; count: number };
