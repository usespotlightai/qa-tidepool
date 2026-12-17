import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../api/client';
import { makeAlert, makeFakeClient, renderWithProviders } from '../test-utils';
import { ServiceAlertsSection } from './ServiceAlertsSection';

function setup(overrides: Partial<ApiClient> = {}) {
  const client = makeFakeClient({
    listServiceAlerts: vi.fn().mockResolvedValue([
      makeAlert({ id: 2, burn_rate_1h: 14.44, resolved_at: null }),
      makeAlert({ id: 1, triggered_at: '2026-11-01T08:00:00.000Z', burn_rate_1h: 6, resolved_at: '2026-11-01T09:00:00.000Z' }),
    ]),
    ...overrides,
  });
  renderWithProviders(<ServiceAlertsSection serviceId={4} />, { client });
  return client;
}

describe('ServiceAlertsSection', () => {
  it('lists each alert with burn rate and whether it is open', async () => {
    const client = setup();
    const region = within(await screen.findByRole('region', { name: 'Error budget alerts' }));
    const rows = await region.findAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('14.4×')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Open')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('6.0×')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Resolved')).toBeInTheDocument();
    expect(client.listServiceAlerts).toHaveBeenCalledWith(4, { limit: 10 });
  });

  it('shows an empty message when there are no alerts', async () => {
    setup({ listServiceAlerts: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText('No budget alerts')).toBeInTheDocument();
  });

  it('shows an alert inside the section when the call fails', async () => {
    setup({ listServiceAlerts: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) });
    const region = screen.getByRole('region', { name: 'Error budget alerts' });
    await waitFor(() => expect(within(region).getByRole('alert')).toBeInTheDocument());
  });
});
