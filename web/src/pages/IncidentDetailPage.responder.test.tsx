import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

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

const tooSmall = new ApiError(400, 'invalid request: Too small: expected string to have >=1 characters', [
  { path: ['responder'], message: 'Too small: expected string to have >=1 characters' },
]);

describe('incident responder', () => {
  it('sets the trimmed responder and shows the returned one', async () => {
    const updateIncident = vi.fn().mockResolvedValue(makeIncident({ responder: 'kim' }));
    setup({ responder: null }, { updateIncident });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Responder name'), '  kim  ');
    await user.click(screen.getByRole('button', { name: 'Set responder' }));
    await waitFor(() => expect(updateIncident).toHaveBeenCalledWith(1, { responder: 'kim' }));
    expect(await screen.findByText('Responder: kim')).toBeInTheDocument();
    expect(screen.getByLabelText('Responder name')).toHaveValue('kim');
  });

  it('keeps one form when a watcher has the same name as the new responder', async () => {
    const updateIncident = vi.fn().mockResolvedValue(makeIncident({ responder: 'kim', watchers: ['kim'] }));
    setup({ responder: null, watchers: ['kim'] }, { updateIncident });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Responder name'), 'kim');
    await user.click(screen.getByRole('button', { name: 'Set responder' }));
    expect(await screen.findByText('Responder: kim')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Responder name')).toHaveLength(1);
  });

  it('starts the field at the current responder', async () => {
    setup({ responder: 'kim' });
    expect(await screen.findByLabelText('Responder name')).toHaveValue('kim');
    expect(screen.getByLabelText('Responder name')).toHaveAttribute('maxlength', '100');
  });

  it('unassigns with null', async () => {
    const updateIncident = vi.fn().mockResolvedValue(makeIncident({ responder: null }));
    setup({ responder: 'kim' }, { updateIncident });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Unassign' }));
    await waitFor(() => expect(updateIncident).toHaveBeenCalledWith(1, { responder: null }));
    expect(await screen.findByText('Responder: Unassigned')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unassign' })).toBeNull();
    expect(screen.getByLabelText('Responder name')).toHaveValue('');
  });

  it('hides Unassign for an unassigned incident', async () => {
    setup({ responder: null });
    await screen.findByText('Responder: Unassigned');
    expect(screen.queryByRole('button', { name: 'Unassign' })).toBeNull();
  });

  it('shows the API issue message on failure and drops it after a success', async () => {
    const updateIncident = vi
      .fn()
      .mockRejectedValueOnce(tooSmall)
      .mockResolvedValue(makeIncident({ responder: 'kim' }));
    setup({ responder: null }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Set responder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too small: expected string to have >=1 characters');
    await user.type(screen.getByLabelText('Responder name'), 'kim');
    await user.click(screen.getByRole('button', { name: 'Set responder' }));
    expect(await screen.findByText('Responder: kim')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('submits a whitespace-only name as empty and shows the API message', async () => {
    const updateIncident = vi.fn().mockRejectedValue(tooSmall);
    setup({ responder: null }, { updateIncident });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Responder name'), '   ');
    await user.click(screen.getByRole('button', { name: 'Set responder' }));
    await waitFor(() => expect(updateIncident).toHaveBeenCalledWith(1, { responder: '' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too small: expected string to have >=1 characters');
  });

  it('shows the error message when there are no issues', async () => {
    const updateIncident = vi.fn().mockRejectedValue(new ApiError(404, 'incident 1 not found'));
    setup({ responder: 'kim' }, { updateIncident });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Unassign' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('incident 1 not found');
  });

  it('disables the buttons while the change is pending', async () => {
    let finish: (value: unknown) => void = () => {};
    const updateIncident = vi.fn().mockReturnValue(new Promise((resolve) => (finish = resolve)));
    setup({ responder: 'kim' }, { updateIncident });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Unassign' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Set responder' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Unassign' })).toBeDisabled();
    finish(makeIncident({ responder: null }));
    expect(await screen.findByText('Responder: Unassigned')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set responder' })).toBeEnabled();
  });

  it('invalidates the incident lists once and not the timeline', async () => {
    const updateIncident = vi.fn().mockResolvedValue(makeIncident({ responder: 'kim' }));
    const { client, invalidate } = setup({ responder: null }, { updateIncident });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Responder name'), 'kim');
    await user.click(screen.getByRole('button', { name: 'Set responder' }));
    expect(await screen.findByText('Responder: kim')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.incidents.lists() });
    expect(client.getIncident).toHaveBeenCalledTimes(1);
    expect(client.listTimeline).toHaveBeenCalledTimes(1);
  });
});
