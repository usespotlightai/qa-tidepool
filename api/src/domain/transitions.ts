import type { IncidentStatus, Severity } from './types.js';

export type TransitionAction = 'acknowledge' | 'resolve' | 'reopen';

export type TransitionResult = { ok: true; next: IncidentStatus } | { ok: false; reason: string };

export function nextStatus(
  current: IncidentStatus,
  severity: Severity,
  action: TransitionAction,
): TransitionResult {
  if (action === 'reopen') {
    return current === 'resolved'
      ? { ok: true, next: 'triggered' }
      : { ok: false, reason: 'incident is not resolved' };
  }
  if (current === 'resolved') return { ok: false, reason: 'incident already resolved' };
  if (action === 'acknowledge') {
    return current === 'triggered'
      ? { ok: true, next: 'acknowledged' }
      : { ok: false, reason: 'incident already acknowledged' };
  }
  if (current === 'acknowledged' || severity === 'SEV4') return { ok: true, next: 'resolved' };
  return {
    ok: false,
    reason: `cannot resolve a triggered ${severity} incident (only SEV4 may skip acknowledge)`,
  };
}
