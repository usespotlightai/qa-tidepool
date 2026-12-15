import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

const owned = { owner_name: 'Ada', owner_email: 'ada@example.com' };

function setup(fields: Record<string, unknown>, overrides = {}) {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(makeIncident(fields)),
    listServices: vi.fn().mockResolvedValue([makeService()]),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
    ...overrides,
  });
  const queryClient = makeTestQueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  renderWithProviders(
    <Routes>
      <Route path="/incidents/:id" element={<IncidentDetailPage />} />
    </Routes>,
    { route: '/incidents/1', client, queryClient },
  );
  return { client, invalidate };
}

describe('incident owner', () => {
  it('sets the owner and shows the returned owner', async () => {
    const setIncidentOwner = vi.fn().mockResolvedValue(makeIncident(owned));
    const { invalidate } = setup({}, { setIncidentOwner });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Owner name'), 'Ada');
    await user.type(screen.getByLabelText('Owner email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Set owner' }));
    await waitFor(() => expect(setIncidentOwner).toHaveBeenCalledWith(1, { name: 'Ada', email: 'ada@example.com' }));
    expect(await screen.findByRole('link', { name: 'ada@example.com' })).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('clears the owner', async () => {
    const setIncidentOwner = vi
      .fn()
      .mockResolvedValue(makeIncident({ owner_name: null, owner_email: null }));
    setup(owned, { setIncidentOwner });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Clear owner' }));
    await waitFor(() => expect(setIncidentOwner).toHaveBeenCalledWith(1, null));
    expect(await screen.findByText('Owner: Unowned')).toBeInTheDocument();
  });

  it('hides Clear for an unowned incident', async () => {
    setup({ owner_name: null, owner_email: null });
    await screen.findByText('Owner: Unowned');
    expect(screen.queryByRole('button', { name: 'Clear owner' })).toBeNull();
  });

  it('shows the API message on failure and drops it after a success', async () => {
    const setIncidentOwner = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(400, 'invalid request: email: Invalid email'))
      .mockResolvedValue(makeIncident(owned));
    setup({ owner_name: null, owner_email: null }, { setIncidentOwner });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Owner name'), 'Ada');
    await user.type(screen.getByLabelText('Owner email'), 'bad');
    await user.click(screen.getByRole('button', { name: 'Set owner' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid request: email: Invalid email');
    await user.click(screen.getByRole('button', { name: 'Set owner' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
