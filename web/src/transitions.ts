import type { IncidentStatus, Severity } from './api/types';

export type TransitionAction = 'acknowledge' | 'resolve' | 'reopen';

// Mirrors api/src/domain/transitions.ts: which actions the API will accept.
export function availableActions(status: IncidentStatus, severity: Severity): TransitionAction[] {
  if (status === 'resolved') return ['reopen'];
  if (status === 'acknowledged') return ['resolve'];
  return severity === 'SEV4' ? ['acknowledge', 'resolve'] : ['acknowledge'];
}

// Mirrors the API: only resolved SEV1/SEV2 incidents have a postmortem.
export function postmortemApplies(status: IncidentStatus, severity: Severity): boolean {
  return status === 'resolved' && (severity === 'SEV1' || severity === 'SEV2');
}
