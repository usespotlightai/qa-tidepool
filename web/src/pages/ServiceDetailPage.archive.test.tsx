import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import { makeFakeClient, makeService, makeServiceStats, makeSlo, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { ServiceDetailPage } from './ServiceDetailPage';

function setup(initial: ReturnType<typeof makeService>, overrides = {}) {
  const client = makeFakeClient({
    getService: vi.fn().mockResolvedValue(initial),
    getServiceRotation: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation')),
    getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation')),
    listMaintenance: vi.fn().mockResolvedValue([]),
    getServiceStats: vi.fn().mockResolvedValue(makeServiceStats()),
    getServiceSlo: vi.fn().mockResolvedValue(makeSlo()),
    listServiceIncidents: vi.fn().mockResolvedValue([]),
    listServiceAlerts: vi.fn().mockResolvedValue([]),
    ...overrides,
  });
  const queryClient = makeTestQueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  renderWithProviders(
    <Routes>
      <Route path="/services/:id" element={<ServiceDetailPage />} />
    </Routes>,
    { route: '/services/1', client, queryClient },
  );
  return { client, invalidate };
}

describe('ServiceDetailPage archiving', () => {
  it('archives, flips the label, and invalidates the list variants but not services.all', async () => {
    const archived = makeService({ archived_at: '2026-01-01T00:00:00Z' });
    const { client, invalidate } = setup(makeService(), { archiveService: vi.fn().mockResolvedValue(archived) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Archive service' }));
    expect(client.archiveService).toHaveBeenCalledWith(1);
    expect(await screen.findByRole('button', { name: 'Unarchive service' })).toBeInTheDocument();
    expect(screen.getByText('Archived')).toBeInTheDocument();
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey);
    expect(keys).toContainEqual(queryKeys.services.lists());
    expect(keys).not.toContainEqual(queryKeys.services.all);
    expect(client.getService).toHaveBeenCalledTimes(1);
  });

  it('unarchives an archived service', async () => {
    const { client } = setup(makeService({ archived_at: '2026-01-01T00:00:00Z' }), {
      unarchiveService: vi.fn().mockResolvedValue(makeService()),
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Unarchive service' }));
    expect(client.unarchiveService).toHaveBeenCalledWith(1);
    expect(await screen.findByRole('button', { name: 'Archive service' })).toBeInTheDocument();
    expect(screen.queryByText('Archived')).not.toBeInTheDocument();
  });

  it('shows an alert when the action fails', async () => {
    setup(makeService(), { archiveService: vi.fn().mockRejectedValue(new Error('boom')) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Archive service' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('boom'));
    expect(screen.getByRole('button', { name: 'Archive service' })).toBeEnabled();
  });
});
