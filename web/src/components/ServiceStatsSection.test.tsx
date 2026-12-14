import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../api/client';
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
    expect(region.getByRole('link')).toHaveAttribute('href', '/incidents/7');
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
    setup({ getServiceStats: vi.fn().mockResolvedValue(makeServiceStats({ last_resolved: null })) });
    expect(await screen.findByText('No incidents resolved yet')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows an alert inside the section when the call fails', async () => {
    setup({ getServiceStats: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) });
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Incidents' })).getByRole('alert')).toBeInTheDocument());
  });
});
