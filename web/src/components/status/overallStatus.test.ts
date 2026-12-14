import { describe, expect, it } from 'vitest';
import type { PublicService, ServiceStatus } from '../../api/types';
import { overallStatus } from './overallStatus';

const svc = (status: ServiceStatus, id: number): PublicService => ({
  id,
  name: `service-${id}`,
  status,
  active_maintenance: null,
  next_maintenance: null,
});

const list = (...statuses: ServiceStatus[]) => statuses.map((s, i) => svc(s, i + 1));

describe('overallStatus', () => {
  it('is operational for an empty list', () => {
    expect(overallStatus([])).toBe('operational');
  });

  it('is operational when every service is operational', () => {
    expect(overallStatus(list('operational', 'operational'))).toBe('operational');
  });

  it.each(['operational', 'maintenance', 'degraded', 'outage'] as const)('uses the status of a single %s service', (status) => {
    expect(overallStatus(list(status))).toBe(status);
  });

  it.each([
    [['operational', 'maintenance'], 'maintenance'],
    [['operational', 'maintenance', 'degraded'], 'degraded'],
    [['operational', 'maintenance', 'degraded', 'outage'], 'outage'],
    [['degraded', 'outage'], 'outage'],
  ] as const)('worst of %j is %s regardless of order', (statuses, expected) => {
    expect(overallStatus(list(...statuses))).toBe(expected);
  });
});
