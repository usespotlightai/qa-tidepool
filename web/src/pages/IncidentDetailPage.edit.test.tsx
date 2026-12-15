import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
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

describe('incident edit', () => {
  it('opens the form when clicking Edit', async () => {
    setup({ title: 'Something broke', severity: 'SEV2' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue('Something broke')).toBeInTheDocument();
  });

  it('closes the form when clicking Cancel', async () => {
    setup({ title: 'Something broke', severity: 'SEV2' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Something broke' })).toBeInTheDocument();
  });

  it('sends PATCH with changed title and severity', async () => {
    const updateIncident = vi.fn().mockResolvedValue(makeIncident({ title: 'New title', severity: 'SEV1' }));
    const { invalidate } = setup({ title: 'Old title', severity: 'SEV2' }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const titleInput = screen.getByDisplayValue('Old title');
    await user.clear(titleInput);
    await user.type(titleInput, 'New title');
    const severitySelect = screen.getByDisplayValue('SEV2') as HTMLSelectElement;
    await user.selectOptions(severitySelect, 'SEV1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateIncident).toHaveBeenCalledWith(1, { title: 'New title', severity: 'SEV1' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'New title' })).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: expect.arrayContaining(['incidents', 1, 'timeline']) });
  });

  it('sends PATCH with only severity when only severity changed', async () => {
    const updateIncident = vi.fn().mockResolvedValue(makeIncident({ severity: 'SEV1' }));
    setup({ title: 'Something broke', severity: 'SEV2' }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const severitySelect = screen.getByDisplayValue('SEV2') as HTMLSelectElement;
    await user.selectOptions(severitySelect, 'SEV1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateIncident).toHaveBeenCalledWith(1, { severity: 'SEV1' }));
  });

  it('sends no request when nothing changed', async () => {
    const updateIncident = vi.fn();
    setup({ title: 'Something broke', severity: 'SEV2' }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateIncident).not.toHaveBeenCalled();
  });

  it('shows required title error client-side for empty title', async () => {
    setup({ title: 'Something broke', severity: 'SEV2' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const titleInput = screen.getByDisplayValue('Something broke');
    await user.clear(titleInput);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a title')).toBeInTheDocument();
  });

  it('shows API message on field error', async () => {
    const updateIncident = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(400, 'validation failed', [{ path: ['title'], message: 'Title too long' }]));
    setup({ title: 'Something broke', severity: 'SEV2' }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const titleInput = screen.getByDisplayValue('Something broke');
    await user.clear(titleInput);
    await user.type(titleInput, 'x'.repeat(300));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Title too long')).toBeInTheDocument();
  });

  it('shows API message in form alert for non-field error', async () => {
    const updateIncident = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(400, 'server error', []));
    setup({ title: 'Something broke', severity: 'SEV2' }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const titleInput = screen.getByDisplayValue('Something broke');
    await user.clear(titleInput);
    await user.type(titleInput, 'New title');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert', { name: '' })).toHaveTextContent('server error');
  });

  it('invalidates detail query on 404', async () => {
    const updateIncident = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(404, 'not found', []));
    const { invalidate } = setup({ title: 'Something broke', severity: 'SEV2' }, { updateIncident });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const titleInput = screen.getByDisplayValue('Something broke');
    await user.clear(titleInput);
    await user.type(titleInput, 'New title');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: expect.arrayContaining(['incidents', 1, 'detail']) }));
  });

  it('shows edit button on resolved incident', async () => {
    setup({ title: 'Something broke', severity: 'SEV2', status: 'resolved' });
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });
});
