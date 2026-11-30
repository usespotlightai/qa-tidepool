export type ServiceStatus = 'maintenance' | 'outage' | 'degraded' | 'operational';

/**
 * Public status of one service. Precedence: an active maintenance window, then an open SEV1
 * (outage), then an open SEV2/SEV3 (degraded). SEV4 never changes the status. The caller passes
 * only the severities of unresolved incidents.
 */
export function deriveServiceStatus(input: {
  activeWindow: unknown;
  openSeverities: string[];
}): ServiceStatus {
  if (input.activeWindow) return 'maintenance';
  if (input.openSeverities.includes('SEV1')) return 'outage';
  if (input.openSeverities.some((s) => s === 'SEV2' || s === 'SEV3')) return 'degraded';
  return 'operational';
}
