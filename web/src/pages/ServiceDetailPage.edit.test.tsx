import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import { makeFakeClient, makeService, makeServiceStats, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { ServiceDetailPage } from './ServiceDetailPage';

function setup(overrides = {}) {
  const client = makeFakeClient({
    getService: vi.fn().mockResolvedValue(makeService()),
    getServiceRotation: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation')),
    getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation')),
    listMaintenance: vi.fn().mockResolvedValue([]),
    getServiceStats: vi.fn().mockResolvedValue(makeServiceStats()),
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
  return { client, invalidate, user: userEvent.setup() };
}

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
}

describe('ServiceDetailPage editing', () => {
  it('sends only changed fields, updates the page and invalidates the list variants', async () => {
    const { client, invalidate, user } = setup({
      updateService: vi.fn().mockResolvedValue(makeService({ name: 'Renamed' })),
    });
    await openForm(user);
    const input = screen.getByLabelText('Name');
    await user.clear(input);
    await user.type(input, '  Renamed ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument();
    expect(client.updateService).toHaveBeenCalledWith(1, { name: 'Renamed' });
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey);
    expect(keys).toContainEqual(queryKeys.services.lists());
    expect(keys).not.toContainEqual(queryKeys.services.all);
  });

  it('changes the owner team', async () => {
    const team = makeService().owner_team;
    const { client, user } = setup({
      updateService: vi.fn().mockResolvedValue(makeService({ owner_team: 'newteam' })),
    });
    await openForm(user);
    const input = screen.getByLabelText('Owner team');
    expect(input).toHaveValue(team);
    await user.clear(input);
    await user.type(input, 'newteam');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Channels for newteam')).toBeInTheDocument();
    expect(client.updateService).toHaveBeenCalledWith(1, { owner_team: 'newteam' });
  });

  it('shows the 409 message, keeps the form open and the typed values', async () => {
    const { user } = setup({
      updateService: vi.fn().mockRejectedValue(new ApiError(409, 'service name already in use')),
    });
    await openForm(user);
    const input = screen.getByLabelText('Name');
    await user.clear(input);
    await user.type(input, 'Taken');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('service name already in use')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Taken');
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows an issue message on the owner team field', async () => {
    const { user } = setup({
      updateService: vi
        .fn()
        .mockRejectedValue(new ApiError(422, 'invalid request', [{ path: ['owner_team'], message: 'too long' }])),
    });
    await openForm(user);
    const input = screen.getByLabelText('Owner team');
    await user.clear(input);
    await user.type(input, 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('too long')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('blocks an empty value without calling the API', async () => {
    const { client, user } = setup();
    await openForm(user);
    await user.clear(screen.getByLabelText('Name'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a name')).toBeInTheDocument();
    expect(client.updateService).not.toHaveBeenCalled();
  });

  it('closes without calling the API when nothing changed', async () => {
    const { client, user } = setup();
    await openForm(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Name')).not.toBeInTheDocument());
    expect(client.updateService).not.toHaveBeenCalled();
  });

  it('cancel restores the original values on reopening', async () => {
    const { user } = setup();
    await openForm(user);
    await user.type(screen.getByLabelText('Name'), 'zzz');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await openForm(user);
    expect(screen.getByLabelText('Name')).toHaveValue(makeService().name);
  });

  it('disables Save while saving', async () => {
    const { user } = setup({ updateService: vi.fn().mockReturnValue(new Promise(() => {})) });
    await openForm(user);
    await user.type(screen.getByLabelText('Name'), 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByLabelText('Name')).toBeDisabled();
  });
});
