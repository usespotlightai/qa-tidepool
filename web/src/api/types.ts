export type Severity = 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';
export type IncidentStatus = 'triggered' | 'acknowledged' | 'resolved';

export interface Service {
  id: number;
  name: string;
  owner_team: string;
  priority: number;
  slo_target: number;
  escalation_timeout_minutes: number;
  archived_at: string | null;
}

export interface Incident {
  id: number;
  service_id: number;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  created_at: string;
  acknowledged_at: string | null;
  acknowledged_by?: string | null;
  resolved_at: string | null;
  responder: string | null;
  resolved_by?: string | null;
  owner_name: string | null;
  owner_email: string | null;
  tags: string[];
  watchers?: string[];
}

export interface TimelineEntry {
  id: number;
  incident_id: number;
  kind: 'note' | 'status_change' | 'escalation' | 'notification';
  body: string;
  author: string | null;
  created_at: string;
}

export interface Person {
  name: string;
  email: string;
}

export type Weekday = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';

export interface ServiceRotation {
  people: Person[];
  handover_weekday: Weekday;
  start_date: string;
}

export interface ServiceStats {
  service_id: number;
  open: { total: number; by_severity: Record<Severity, number> };
  created: { last_7_days: number; last_30_days: number };
  last_resolved: { id: number; resolved_at: string } | null;
  last_incident_at: string | null;
  last_incident: { id: number; status: IncidentStatus; created_at: string } | null;
}

export interface ServiceOnCall {
  service_id: number;
  person: Person;
  shift_start: string;
  shift_end: string;
}

export interface Escalation {
  id: number;
  incident_id: number;
  from_name: string;
  to_name: string;
  to_email: string;
  created_at: string;
}

export type ActionItemStatus = 'open' | 'done';

export interface ActionItem {
  id: number;
  postmortem_id: number;
  title: string;
  owner_email: string;
  due_date: string;
  status: ActionItemStatus;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  incident_id: number;
  service_id: number;
  service_name: string;
  overdue: boolean;
}

export type PostmortemState = 'draft' | 'in_review' | 'published';

export interface PostmortemTimelineEntry {
  at: string;
  kind: 'note' | 'status_change' | 'escalation' | 'notification';
  text: string;
}

export interface Postmortem {
  id: number;
  incident_id: number;
  summary: string;
  impact: string;
  root_cause: string;
  timeline: PostmortemTimelineEntry[];
  state: PostmortemState;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  // Only the GET routes send this; create/update/submit/return/publish responses omit it.
  action_items?: ActionItem[];
}

export interface ErrorBudget {
  total_seconds: number;
  used_seconds: number;
  remaining_seconds: number;
}

export interface BurnRate {
  '1h': number;
  '6h': number;
}

export interface BudgetAlert {
  id: number;
  triggered_at: string;
  burn_rate_1h: number;
  threshold: number;
}

export interface ServiceBudgetAlert extends BudgetAlert {
  service_id: number;
  resolved_at: string | null;
}

export interface SloReport {
  service_id: number;
  service_name: string;
  window_days: number;
  slo_target: number;
  availability_percent: number;
  error_budget: ErrorBudget;
  burn_rate: BurnRate;
  alert: BudgetAlert | null;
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

export type ServiceStatus = 'operational' | 'degraded' | 'outage' | 'maintenance';

export interface PublicMaintenanceWindow {
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
}

export interface PublicService {
  id: number;
  name: string;
  status: ServiceStatus;
  active_maintenance: PublicMaintenanceWindow | null;
  next_maintenance: PublicMaintenanceWindow | null;
}

export interface PublicUptimeDay {
  date: string;
  uptime_percent: number;
}

export interface PublicServiceUptime {
  id: number;
  name: string;
  days: PublicUptimeDay[];
}

export interface PublicUptime {
  days: number;
  services: PublicServiceUptime[];
}

export interface PublicStatus {
  generated_at: string;
  services: PublicService[];
}

export type PublicIncidentStatus = 'investigating' | 'identified' | 'monitoring' | 'resolved';

/** Must match PUBLIC_UPDATE_STATUSES in api/src/public-updates.ts. */
export const PUBLIC_UPDATE_STATUSES: PublicIncidentStatus[] = ['investigating', 'identified', 'monitoring', 'resolved'];

/** A public update as listed by GET /incidents/:id/public-updates. */
export interface PublicUpdate {
  id: number;
  incident_id: number;
  status: PublicIncidentStatus;
  message: string;
  created_at: string;
}

export interface PublicIncidentUpdate {
  status: PublicIncidentStatus;
  message: string;
  created_at: string;
}

export interface PublicIncident {
  id: number;
  service_id: number;
  service_name: string;
  title: string;
  status: PublicIncidentStatus;
  started_at: string;
  updates: PublicIncidentUpdate[];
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

/** Returned once by create, and by PATCH when a secret is sent. */
export type WebhookSubscriptionWithSecret = WebhookSubscription & { secret: string };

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
  event: { id: number; type: WebhookEventType | 'webhook.ping'; created_at: string; payload?: unknown };
  attempts: WebhookAttempt[];
}

/** The ping route returns the raw rows: no event or attempts on the delivery, and `succeeded` is 0 or 1. */
export interface WebhookPingResult {
  delivery: Omit<WebhookDelivery, 'event' | 'attempts'>;
  attempt: Omit<WebhookAttempt, 'succeeded'> & { delivery_id: number; succeeded: number };
}

export interface DurationStats {
  count: number;
  median_seconds: number | null;
  p90_seconds: number | null;
}

export interface ServiceResponseTimes {
  service_id: number;
  service_name: string;
  owner_team: string;
  incident_count: number;
  mtta: DurationStats;
  mttr: DurationStats;
}

export interface TeamResponseTimes {
  team: string;
  incident_count: number;
  mtta: DurationStats;
  mttr: DurationStats;
}

export interface ResponseTimesReport {
  from: string;
  to: string;
  services: ServiceResponseTimes[];
  teams: TeamResponseTimes[];
}

export interface VolumeWeek {
  week_start: string;
  total: number;
  by_severity: Record<Severity, number>;
}

export interface VolumeReport {
  from: string;
  to: string;
  weeks: VolumeWeek[];
}

export type ChannelKind = 'email' | 'slack';

interface ChannelBase {
  id: number;
  team: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface EmailChannel extends ChannelBase {
  kind: 'email';
  address: string;
}

/** The Slack webhook URL is never returned by the API; `webhook_url_set` stands in for it. */
export interface SlackChannel extends ChannelBase {
  kind: 'slack';
  webhook_url_set: true;
}

export type Channel = EmailChannel | SlackChannel;
