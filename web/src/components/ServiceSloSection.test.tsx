import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../api/client';
import { makeFakeClient, makeSlo, renderWithProviders } from '../test-utils';
import { ServiceSloSection } from './ServiceSloSection';

function setup(overrides: Partial<ApiClient> = {}) {
  const client = makeFakeClient({ getServiceSlo: vi.fn().mockResolvedValue(makeSlo()), ...overrides });
  renderWithProviders(<ServiceSloSection serviceId={4} serviceName="api" />, { client });
  return client;
}

describe('ServiceSloSection', () => {
  it('renders availability, used and remaining for a service', async () => {
    const client = setup();
    const region = within(await screen.findByRole('region', { name: 'Availability and error budget' }));
    expect(await region.findByText('Last 30 days')).toBeInTheDocument();
    expect(region.getByText('Availability: 99.950%')).toBeInTheDocument();
    expect(client.getServiceSlo).toHaveBeenCalledWith(4);
  });

  it('shows the budget bar with used and remaining', async () => {
    setup();
    const region = within(await screen.findByRole('region', { name: 'Availability and error budget' }));
    expect(await region.findByText(/Remaining:/)).toBeInTheDocument();
  });

  it('shows the over-budget text when remaining is negative', async () => {
    setup({
      getServiceSlo: vi.fn().mockResolvedValue(
        makeSlo({ error_budget: { total_seconds: 2592, used_seconds: 2700, remaining_seconds: -108 } }),
      ),
    });
    const region = within(await screen.findByRole('region', { name: 'Availability and error budget' }));
    expect(await region.findByText(/Over budget/)).toBeInTheDocument();
  });

  it('shows an alert inside the section when the call fails with 500', async () => {
    setup({ getServiceSlo: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) });
    const region = screen.getByRole('region', { name: 'Availability and error budget' });
    await waitFor(() => expect(within(region).getByRole('alert')).toBeInTheDocument());
  });

  it('shows an alert inside the section when the call fails with 404', async () => {
    setup({ getServiceSlo: vi.fn().mockRejectedValue(new ApiError(404, 'not found')) });
    const region = screen.getByRole('region', { name: 'Availability and error budget' });
    await waitFor(() => expect(within(region).getByRole('alert')).toBeInTheDocument());
  });
});
