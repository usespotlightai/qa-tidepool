import type { PublicService, ServiceStatus } from '../../api/types';

// Worst first: outage > degraded > maintenance > operational.
const PRECEDENCE: ServiceStatus[] = ['outage', 'degraded', 'maintenance'];

export function overallStatus(services: PublicService[]): ServiceStatus {
  return PRECEDENCE.find((s) => services.some((svc) => svc.status === s)) ?? 'operational';
}

export const BANNER_TEXT: Record<ServiceStatus, string> = {
  operational: 'All systems operational',
  degraded: 'Some services degraded',
  outage: 'Service outage',
  maintenance: 'Scheduled maintenance',
};
