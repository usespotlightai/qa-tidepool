import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PublicService, ServiceStatus } from '../../api/types';
import { StatusBanner } from './StatusBanner';

const svc = (status: ServiceStatus, id: number): PublicService => ({
  id,
  name: `service-${id}`,
  status,
  active_maintenance: null,
  next_maintenance: null,
});

const list = (...statuses: ServiceStatus[]) => statuses.map((s, i) => svc(s, i + 1));

describe('StatusBanner', () => {
  it.each([
    ['operational', 'All systems operational'],
    ['maintenance', 'Scheduled maintenance'],
    ['degraded', 'Some services degraded'],
    ['outage', 'Service outage'],
  ] as const)('renders %s as "%s"', (status, text) => {
    render(<StatusBanner services={list(status)} />);

    const banner = screen.getByTestId('status-banner');
    expect(banner).toHaveTextContent(text);
    expect(banner).toHaveClass('status-banner', `status-${status}`);
  });

  it('renders operational for an empty list', () => {
    render(<StatusBanner services={[]} />);

    const banner = screen.getByTestId('status-banner');
    expect(banner).toHaveTextContent('All systems operational');
    expect(banner).toHaveClass('status-banner', 'status-operational');
  });

  it('shows the worst status for a mixed list', () => {
    render(<StatusBanner services={list('operational', 'degraded', 'outage')} />);

    const banner = screen.getByTestId('status-banner');
    expect(banner).toHaveTextContent('Service outage');
    expect(banner).toHaveClass('status-outage');
    expect(banner).not.toHaveClass('status-operational');
  });
});
