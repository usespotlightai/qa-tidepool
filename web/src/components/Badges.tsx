import type { DeliveryStatus, IncidentStatus, MaintenanceState, Severity } from '../api/types';

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`badge sev-${severity}`}>{severity}</span>;
}

export function StatusBadge({ status }: { status: IncidentStatus }) {
  return <span className={`badge status-${status}`}>{status}</span>;
}

export function MaintenanceStateBadge({ state }: { state: MaintenanceState }) {
  return <span className={`badge maint-${state}`}>{state}</span>;
}

export function DeliveryStatusBadge({ status }: { status: DeliveryStatus }) {
  return <span className={`badge delivery-${status}`}>{status}</span>;
}
