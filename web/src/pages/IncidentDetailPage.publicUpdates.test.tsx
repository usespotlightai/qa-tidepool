import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../api/queryKeys';
import type { PublicUpdate } from '../api/types';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

const row = (id: number, over: Partial<PublicUpdate> = {}): PublicUpdate => ({
  id,
  incident_id: 1,
  status: 'investigating',
  message: `message ${id}`,
  created_at: `2026-12-01T10:0${id}:00.000Z`,
  ...over,
});

function setup(overrides = {}) {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(makeIncident()),
    listServices: vi.fn().mockResolvedValue([makeService()]),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
    listPublicUpdates: vi.fn().mockResolvedValue([]),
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
  return { client, invalidate, queryClient };
}

const box = () => screen.findByRole('textbox', { name: 'Public update message' });
const post = () => screen.getByRole('button', { name: 'Post public update' });

describe('public updates', () => {
  it('lists updates in the order the API returns them', async () => {
    setup({ listPublicUpdates: vi.fn().mockResolvedValue([row(2), row(1)]) });
    const list = await screen.findByTestId('public-updates');
    const items = list.querySelectorAll('li');
    expect(items[0]).toHaveTextContent('message 2');
    expect(items[1]).toHaveTextContent('message 1');
  });

  it('shows the empty state', async () => {
    setup();
    expect(await screen.findByText('No public updates yet.')).toBeInTheDocument();
  });

  it('shows an inline error and keeps the rest of the page when the list fails', async () => {
    setup({ listPublicUpdates: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByText('Could not load public updates')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Timeline' })).toBeInTheDocument();
  });

  it('preselects the latest status', async () => {
    setup({ listPublicUpdates: vi.fn().mockResolvedValue([row(2, { status: 'monitoring' }), row(1)]) });
    await screen.findByTestId('public-updates');
    expect(screen.getByRole('combobox', { name: 'Public update status' })).toHaveValue('monitoring');
  });

  it('posts a trimmed message, shows the new row first and clears the field', async () => {
    const addPublicUpdate = vi.fn().mockResolvedValue(row(2, { status: 'identified', message: 'found it' }));
    const { invalidate } = setup({ addPublicUpdate, listPublicUpdates: vi.fn().mockResolvedValue([row(1)]) });
    const user = userEvent.setup();
    await screen.findByTestId('public-updates');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Public update status' }), 'identified');
    await user.type(await box(), '  found it  ');
    await user.click(post());
    await waitFor(() => expect(addPublicUpdate).toHaveBeenCalledWith(1, { status: 'identified', message: 'found it' }));
    const items = (await screen.findByTestId('public-updates')).querySelectorAll('li');
    expect(items[0]).toHaveTextContent('found it');
    expect(items).toHaveLength(2);
    expect(await box()).toHaveValue('');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.public.all });
  });

  it('blocks an empty message without calling the API', async () => {
    const addPublicUpdate = vi.fn();
    setup({ addPublicUpdate });
    const user = userEvent.setup();
    await user.type(await box(), '   ');
    await user.click(post());
    expect(await screen.findByText('Message cannot be empty')).toBeInTheDocument();
    expect(addPublicUpdate).not.toHaveBeenCalled();
  });

  it('shows the API error and keeps the typed text', async () => {
    setup({ addPublicUpdate: vi.fn().mockRejectedValue(new Error('invalid request')) });
    const user = userEvent.setup();
    await user.type(await box(), 'hello');
    await user.click(post());
    expect(await screen.findByText('invalid request')).toBeInTheDocument();
    expect(await box()).toHaveValue('hello');
  });
});
