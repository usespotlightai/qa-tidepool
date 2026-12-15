import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../api/client';
import { makeFakeClient, makeIncident, renderWithProviders } from '../test-utils';
import { ServiceRecentIncidentsSection } from './ServiceRecentIncidentsSection';

function setup(overrides: Partial<ApiClient> = {}) {
  const client = makeFakeClient({
    listServiceIncidents: vi.fn().mockResolvedValue([
      makeIncident({ id: 7, title: 'DB down', severity: 'SEV1', status: 'acknowledged' }),
      makeIncident({ id: 6, title: 'Slow', severity: 'SEV3', status: 'resolved' }),
    ]),
    ...overrides,
  });
  renderWithProviders(<ServiceRecentIncidentsSection serviceId={4} />, { client });
  return client;
}

const region = () => within(screen.getByRole('region', { name: 'Recent incidents' }));

describe('ServiceRecentIncidentsSection', () => {
  it('lists incidents with a title link, severity and status', async () => {
    const client = setup();
    expect(await region().findByRole('link', { name: 'DB down' })).toHaveAttribute('href', '/incidents/7');
    expect(region().getByRole('link', { name: 'Slow' })).toHaveAttribute('href', '/incidents/6');
    expect(region().getByText('SEV1')).toBeInTheDocument();
    expect(region().getByText('acknowledged')).toBeInTheDocument();
    expect(region().getByText('SEV3')).toBeInTheDocument();
    expect(region().getByText('resolved')).toBeInTheDocument();
    expect(client.listServiceIncidents).toHaveBeenCalledWith(4, { limit: 5 });
  });

  it('says so when there are no incidents', async () => {
    setup({ listServiceIncidents: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText('No incidents yet')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows an alert inside the section when the call fails', async () => {
    setup({ listServiceIncidents: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) });
    await waitFor(() => expect(region().getByRole('alert')).toBeInTheDocument());
  });
});
