import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { makeFakeClient, renderWithProviders } from '../test-utils';
import { ServiceCreateForm } from './ServiceCreateForm';

describe('ServiceCreateForm', () => {
  it('shows empty inputs and buttons', () => {
    const onClose = vi.fn();
    renderWithProviders(<ServiceCreateForm onClose={onClose} />, { client: makeFakeClient() });
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Owner team')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Create service' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('shows empty-field errors without calling the API', async () => {
    const createService = vi.fn();
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    expect(screen.getByText('Enter a name')).toBeInTheDocument();
    expect(screen.getByText('Enter an owner team')).toBeInTheDocument();
    expect(createService).not.toHaveBeenCalled();
  });

  it('trims whitespace and calls createService', async () => {
    const createService = vi.fn().mockResolvedValue({ id: 1, name: 'api', owner_team: 'platform', priority: 3, slo_target: 99.9, escalation_timeout_minutes: 15, archived_at: null });
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().type(screen.getByLabelText('Name'), '  api  ');
    await userEvent.setup().type(screen.getByLabelText('Owner team'), '  platform  ');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    await waitFor(() => {
      expect(createService).toHaveBeenCalledWith({ name: 'api', owner_team: 'platform' });
    });
  });

  it('closes and clears the form on success', async () => {
    const createService = vi.fn().mockResolvedValue({ id: 1, name: 'api', owner_team: 'platform', priority: 3, slo_target: 99.9, escalation_timeout_minutes: 15, archived_at: null });
    const onClose = vi.fn();
    const onCreated = vi.fn();
    renderWithProviders(<ServiceCreateForm onClose={onClose} onCreated={onCreated} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().type(screen.getByLabelText('Name'), 'api');
    await userEvent.setup().type(screen.getByLabelText('Owner team'), 'platform');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('shows a 409 as a name error', async () => {
    const createService = vi.fn().mockRejectedValue(new ApiError(409, 'service name already in use'));
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().type(screen.getByLabelText('Name'), 'api');
    await userEvent.setup().type(screen.getByLabelText('Owner team'), 'platform');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    await waitFor(() => {
      expect(screen.getByText('service name already in use')).toBeInTheDocument();
    });
  });

  it('shows per-field validation errors from the API', async () => {
    const createService = vi.fn().mockRejectedValue(new ApiError(400, 'invalid request', [{ path: ['name'], message: 'must not contain line breaks' }]));
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().type(screen.getByLabelText('Name'), 'api');
    await userEvent.setup().type(screen.getByLabelText('Owner team'), 'platform');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    await waitFor(() => {
      expect(screen.getByText('must not contain line breaks')).toBeInTheDocument();
    });
  });

  it('shows a form-level alert for other errors', async () => {
    const createService = vi.fn().mockRejectedValue(new ApiError(500, 'server error'));
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().type(screen.getByLabelText('Name'), 'api');
    await userEvent.setup().type(screen.getByLabelText('Owner team'), 'platform');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('server error');
    });
  });

  it('disables inputs while submitting', async () => {
    let resolveCreate: (service: { id: number; name: string; owner_team: string; priority: number; slo_target: number; escalation_timeout_minutes: number; archived_at: null }) => void;
    const createService = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }) as Promise<any>,
    );
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient({ createService }) });
    await userEvent.setup().type(screen.getByLabelText('Name'), 'api');
    await userEvent.setup().type(screen.getByLabelText('Owner team'), 'platform');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create service' }));
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.getByLabelText('Owner team')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create service' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    resolveCreate!({ id: 1, name: 'api', owner_team: 'platform', priority: 3, slo_target: 99.9, escalation_timeout_minutes: 15, archived_at: null });
  });

  it('calls onClose when Cancel is clicked', async () => {
    const onClose = vi.fn();
    renderWithProviders(<ServiceCreateForm onClose={onClose} />, { client: makeFakeClient() });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('enforces maxLength on inputs', () => {
    renderWithProviders(<ServiceCreateForm onClose={vi.fn()} />, { client: makeFakeClient() });
    expect(screen.getByLabelText('Name')).toHaveAttribute('maxLength', '100');
    expect(screen.getByLabelText('Owner team')).toHaveAttribute('maxLength', '64');
  });
});
