export type Severity = 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';
export type IncidentStatus = 'triggered' | 'acknowledged' | 'resolved';

export interface Service {
  id: number;
  name: string;
  owner_team: string;
}

export interface ServiceSummary extends Service {
  open_incidents: number;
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
  assignee: string | null;
}

export interface TimelineEntry {
  id: number;
  incident_id: number;
  kind: 'note' | 'status_change';
  body: string;
  author: string | null;
  created_at: string;
}
