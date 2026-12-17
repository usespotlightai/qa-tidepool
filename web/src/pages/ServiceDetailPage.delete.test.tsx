import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
      <Route path="/services" element={<h1>Services list</h1>} />
      <Route path="/services/:id" element={<ServiceDetailPage />} />
    </Routes>,
    { route: '/services/1', client, queryClient },
  );
  return { client, invalidate, queryClient };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ServiceDetailPage deleting', () => {
  it('deletes after confirming, returns to the list and invalidates the list variants but not services.all', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { client, invalidate, queryClient } = setup(makeService(), { deleteService: vi.fn().mockResolvedValue(undefined) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete service' }));
    expect(client.deleteService).toHaveBeenCalledWith(1);
    expect(await screen.findByRole('heading', { name: 'Services list' })).toBeInTheDocument();
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey);
    expect(keys).toContainEqual(queryKeys.services.lists());
    expect(keys).not.toContainEqual(queryKeys.services.all);
    expect(queryClient.getQueryData(queryKeys.services.detail(1))).toBeUndefined();
    expect(client.getService).toHaveBeenCalledTimes(1);
  });

  it('asks with the service name and says the delete cannot be undone', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    setup(makeService({ name: 'checkout' }));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete service' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    const message = confirm.mock.calls[0]?.[0];
    expect(message).toContain('"checkout"');
    expect(message).toContain('cannot be undone');
    expect(message).toContain('on-call rotation, maintenance windows, budget alerts, probe results and webhook subscriptions');
  });

  it('does nothing when the confirm is cancelled', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { client } = setup(makeService(), { deleteService: vi.fn() });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete service' }));
    expect(client.deleteService).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: makeService().name })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Services list' })).not.toBeInTheDocument();
  });

  it("shows the API's archive suggestion on 409 and stays on the page", async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const message = 'service has incidents (2); archive it instead with POST /services/1/archive';
    setup(makeService(), { deleteService: vi.fn().mockRejectedValue(new ApiError(409, message)) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete service' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    expect(screen.getByRole('heading', { name: makeService().name })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Services list' })).not.toBeInTheDocument();
  });

  it('shows an alert on any other failure and re-enables the button', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    setup(makeService(), { deleteService: vi.fn().mockRejectedValue(new Error('boom')) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete service' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('boom'));
    expect(screen.getByRole('button', { name: 'Delete service' })).toBeEnabled();
  });

  it('offers delete on an archived service too', async () => {
    setup(makeService({ archived_at: '2026-01-01T00:00:00Z' }));
    expect(await screen.findByRole('button', { name: 'Delete service' })).toBeEnabled();
  });
});
