import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../api/client';
import { browserTimeZone, formatTime } from '../format';
import { makeFakeClient, makeServiceStats, renderWithProviders } from '../test-utils';
import { ServiceStatsSection } from './ServiceStatsSection';

function setup(overrides: Partial<ApiClient> = {}) {
  const client = makeFakeClient({ getServiceStats: vi.fn().mockResolvedValue(makeServiceStats()), ...overrides });
  renderWithProviders(<ServiceStatsSection serviceId={4} />, { client });
  return client;
}

describe('ServiceStatsSection', () => {
  it('shows the open total, severity breakdown and last resolved link', async () => {
    const client = setup();
    const region = within(await screen.findByRole('region', { name: 'Incidents' }));
    expect(await region.findByText('Open incidents: 3')).toBeInTheDocument();
    expect(region.getByText('SEV1 0 · SEV2 1 · SEV3 2 · SEV4 0')).toBeInTheDocument();
    expect(region.getAllByRole('link').map((l) => l.getAttribute('href'))).toContain('/incidents/7');
    expect(client.getServiceStats).toHaveBeenCalledWith(4);
  });

  it('shows zero open', async () => {
    setup({
      getServiceStats: vi.fn().mockResolvedValue(
        makeServiceStats({ open: { total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } } }),
      ),
    });
    expect(await screen.findByText('Open incidents: 0')).toBeInTheDocument();
  });

  it('says so when nothing has been resolved', async () => {
    setup({ getServiceStats: vi.fn().mockResolvedValue(makeServiceStats({ last_resolved: null, last_incident: null })) });
    expect(await screen.findByText('No incidents resolved yet')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows the last incident as relative time, linked, with the exact time on hover', async () => {
    const created_at = new Date(Date.now() - 3 * 86400_000 - 60_000).toISOString();
    setup({ getServiceStats: vi.fn().mockResolvedValue(makeServiceStats({ last_incident: { id: 12, status: 'triggered', created_at } })) });
    const link = await screen.findByRole('link', { name: '3 days ago' });
    expect(link).toHaveAttribute('href', '/incidents/12');
    expect(link).toHaveAttribute('title', formatTime(created_at, browserTimeZone()));
    expect(link.parentElement).toHaveTextContent('Last incident: 3 days ago (ongoing)');
  });

  it.each(['acknowledged', 'resolved'] as const)('marks a %s last incident', async (status) => {
    const created_at = new Date(Date.now() - 2 * 3600_000 - 60_000).toISOString();
    setup({ getServiceStats: vi.fn().mockResolvedValue(makeServiceStats({ last_incident: { id: 12, status, created_at } })) });
    const link = await screen.findByRole('link', { name: '2 hours ago' });
    expect(link.parentElement).toHaveTextContent(status === 'resolved' ? '(resolved)' : '(ongoing)');
  });

  it('says so when there has been no incident', async () => {
    setup({ getServiceStats: vi.fn().mockResolvedValue(makeServiceStats({ last_incident: null, last_resolved: null })) });
    expect(await screen.findByText('No incidents yet')).toBeInTheDocument();
    expect(screen.queryByText(/Last incident/)).not.toBeInTheDocument();
  });

  it('shows an alert inside the section when the call fails', async () => {
    setup({ getServiceStats: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) });
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Incidents' })).getByRole('alert')).toBeInTheDocument());
  });
});
