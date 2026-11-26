import type { IncidentStatus, Severity } from './api/types';

export type TransitionAction = 'acknowledge' | 'resolve';

// Mirrors api/src/domain/transitions.ts: which actions the API will accept.
export function availableActions(status: IncidentStatus, severity: Severity): TransitionAction[] {
  if (status === 'resolved') return [];
  if (status === 'acknowledged') return ['resolve'];
  return severity === 'SEV4' ? ['acknowledge', 'resolve'] : ['acknowledge'];
}
