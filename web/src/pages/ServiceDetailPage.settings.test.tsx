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

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Edit settings' }));
}

describe('ServiceDetailPage editing settings', () => {
  it('opens the form prefilled with the current values', async () => {
    setup(makeService({ priority: 2, slo_target: 99.5, escalation_timeout_minutes: 30 }));
    await openForm(userEvent.setup());
    expect(screen.getByLabelText('Priority')).toHaveValue(2);
    expect(screen.getByLabelText('SLO target %')).toHaveValue(99.5);
    expect(screen.getByLabelText('Escalation timeout (minutes)')).toHaveValue(30);
  });

  it('sends only the changed field, updates the page and invalidates lists but not services.all', async () => {
    const { client, invalidate } = setup(makeService(), { updateService: vi.fn().mockResolvedValue(makeService({ priority: 2 })) });
    const user = userEvent.setup();
    await openForm(user);
    await user.clear(screen.getByLabelText('Priority'));
    await user.type(screen.getByLabelText('Priority'), '2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.updateService).toHaveBeenCalledWith(1, { priority: 2 }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit service settings' })).not.toBeInTheDocument());
    expect(screen.getByText('Priority').nextElementSibling).toHaveTextContent('2');
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey);
    expect(keys).toContainEqual(queryKeys.services.lists());
    expect(keys).not.toContainEqual(queryKeys.services.all);
    expect(client.getService).toHaveBeenCalledTimes(1);
  });

  it('makes no request and closes when nothing changed', async () => {
    const { client } = setup(makeService());
    const user = userEvent.setup();
    await openForm(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(client.updateService).not.toHaveBeenCalled();
    expect(screen.queryByRole('form', { name: 'Edit service settings' })).not.toBeInTheDocument();
  });

  it("shows the API's validation messages and keeps the input", async () => {
    setup(makeService(), {
      updateService: vi
        .fn()
        .mockRejectedValue(new ApiError(400, 'invalid request: slo_target too big', [{ path: ['slo_target'], message: 'slo_target too big' }])),
    });
    const user = userEvent.setup();
    await openForm(user);
    await user.clear(screen.getByLabelText('SLO target %'));
    await user.type(screen.getByLabelText('SLO target %'), '120');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('slo_target: slo_target too big');
    expect(screen.getByLabelText('SLO target %')).toHaveValue(120);
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('shows a plain error message when there are no issues', async () => {
    setup(makeService(), { updateService: vi.fn().mockRejectedValue(new Error('boom')) });
    const user = userEvent.setup();
    await openForm(user);
    await user.clear(screen.getByLabelText('Priority'));
    await user.type(screen.getByLabelText('Priority'), '4');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('disables Save while the request is pending', async () => {
    setup(makeService(), { updateService: vi.fn().mockReturnValue(new Promise(() => {})) });
    const user = userEvent.setup();
    await openForm(user);
    await user.clear(screen.getByLabelText('Priority'));
    await user.type(screen.getByLabelText('Priority'), '4');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  });
});
