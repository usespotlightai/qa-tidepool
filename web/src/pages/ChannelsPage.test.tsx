import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { makeChannel, makeFakeClient, makeSlackChannel, renderWithProviders } from '../test-utils';
import { ChannelsPage } from './ChannelsPage';

afterEach(() => vi.restoreAllMocks());

const HOOK = 'https://hooks.slack.com/services/T000/B000/XXXX';

function setup(overrides = {}, route = '/teams/platform/channels') {
  const client = makeFakeClient({ listChannels: vi.fn().mockResolvedValue([]), ...overrides });
  renderWithProviders(
    <Routes>
      <Route path="/teams/:team/channels" element={<ChannelsPage />} />
    </Routes>,
    { client, route },
  );
  return client;
}

describe('ChannelsPage', () => {
  it('lists channels without any webhook URL', async () => {
    setup({ listChannels: vi.fn().mockResolvedValue([makeChannel(), makeSlackChannel()]) });
    expect(await screen.findByRole('heading', { name: 'Channels for platform' })).toBeInTheDocument();
    expect(await screen.findByText('oncall@example.com')).toBeInTheDocument();
    expect(screen.getByText('Webhook set')).toBeInTheDocument();
    expect(screen.getByText('#oncall')).toBeInTheDocument();
  });

  it('decodes the team name from the route', async () => {
    const client = setup({}, '/teams/data%20eng/channels');
    expect(await screen.findByRole('heading', { name: 'Channels for data eng' })).toBeInTheDocument();
    expect(client.listChannels).toHaveBeenCalledWith('data eng', {});
  });

  it('shows the empty state', async () => {
    setup();
    expect(await screen.findByText('No channels yet.')).toBeInTheDocument();
  });

  it('shows a list error', async () => {
    setup({ listChannels: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('adds an email channel and reloads', async () => {
    const createChannel = vi.fn().mockResolvedValue(makeChannel());
    const listChannels = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([makeChannel()]);
    setup({ createChannel, listChannels });
    await screen.findByText('No channels yet.');
    await userEvent.type(screen.getByLabelText('Email address'), 'oncall@example.com');
    await userEvent.type(screen.getByLabelText('Name (optional)'), 'pager');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(createChannel).toHaveBeenCalledWith('platform', { kind: 'email', address: 'oncall@example.com', name: 'pager' });
    expect(await screen.findByRole('cell', { name: 'oncall@example.com' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toHaveValue('');
  });

  it('adds a slack channel and never shows the URL afterwards', async () => {
    const createChannel = vi.fn().mockResolvedValue(makeSlackChannel());
    setup({ createChannel });
    await screen.findByText('No channels yet.');
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'slack');
    await userEvent.type(screen.getByLabelText('Slack webhook URL'), HOOK);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(createChannel).toHaveBeenCalledWith('platform', { kind: 'slack', webhook_url: HOOK });
    await waitFor(() => expect(screen.getByLabelText('Slack webhook URL')).toHaveValue(''));
    expect(screen.queryByDisplayValue(HOOK)).toBeNull();
    expect(screen.queryByText(HOOK)).toBeNull();
  });

  it.each(['http://hooks.slack.com/services/T/B/X', 'https://evil.example/services/T/B/X', 'https://hooks.slack.com/other', 'nope'])(
    'rejects slack URL %s client-side',
    async (bad) => {
      const createChannel = vi.fn();
      setup({ createChannel });
      await screen.findByText('No channels yet.');
      await userEvent.selectOptions(screen.getByLabelText('Kind'), 'slack');
      await userEvent.type(screen.getByLabelText('Slack webhook URL'), bad);
      await userEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('must be an https://hooks.slack.com/services/ URL');
      expect(createChannel).not.toHaveBeenCalled();
    },
  );

  it('shows the API 400 message next to the field', async () => {
    const createChannel = vi.fn().mockRejectedValue(new ApiError(400, 'invalid request: bad', [{ path: ['address'], message: 'must be a valid email' }]));
    setup({ createChannel });
    await screen.findByText('No channels yet.');
    await userEvent.type(screen.getByLabelText('Email address'), 'a@b.c');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('must be a valid email')).toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Email address')).toHaveAccessibleDescription('must be a valid email');
  });

  it('shows a form-level alert when the team is not found', async () => {
    setup({ createChannel: vi.fn().mockRejectedValue(new ApiError(404, 'team platform not found')) });
    await screen.findByText('No channels yet.');
    await userEvent.type(screen.getByLabelText('Email address'), 'a@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('team platform not found');
  });

  it('filters by the kind in the URL', async () => {
    const client = setup({ listChannels: vi.fn().mockResolvedValue([makeSlackChannel()]) }, '/teams/platform/channels?kind=slack');
    expect(await screen.findByText('#oncall')).toBeInTheDocument();
    expect(client.listChannels).toHaveBeenCalledWith('platform', { kind: 'slack' });
    expect(screen.getByLabelText('Filter by kind')).toHaveValue('slack');
  });

  it('refetches and updates the URL when the kind filter changes', async () => {
    const client = setup({ listChannels: vi.fn().mockResolvedValue([makeChannel()]) });
    await screen.findByText('oncall@example.com');
    expect(client.listChannels).toHaveBeenLastCalledWith('platform', {});
    await userEvent.selectOptions(screen.getByLabelText('Filter by kind'), 'email');
    await waitFor(() => expect(client.listChannels).toHaveBeenLastCalledWith('platform', { kind: 'email' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/teams/platform/channels?kind=email');
    await userEvent.selectOptions(screen.getByLabelText('Filter by kind'), '');
    expect(screen.getByTestId('location')).not.toHaveTextContent('kind=');
    expect(client.listChannels).toHaveBeenLastCalledWith('platform', {});
  });

  it('treats an unknown kind in the URL as all kinds', async () => {
    const client = setup({}, '/teams/platform/channels?kind=sms');
    expect(await screen.findByText('No channels yet.')).toBeInTheDocument();
    expect(client.listChannels).toHaveBeenCalledWith('platform', {});
    expect(screen.getByLabelText('Filter by kind')).toHaveValue('');
  });

  it('keeps the filter visible when no channel has the kind', async () => {
    setup({}, '/teams/platform/channels?kind=email');
    expect(await screen.findByText('No channels of this kind.')).toBeInTheDocument();
    expect(screen.queryByText('No channels yet.')).toBeNull();
    expect(screen.getByLabelText('Filter by kind')).toHaveValue('email');
  });

  it('reloads the filtered list after adding a channel', async () => {
    const createChannel = vi.fn().mockResolvedValue(makeChannel());
    const listChannels = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([makeChannel()]);
    setup({ createChannel, listChannels }, '/teams/platform/channels?kind=email');
    await screen.findByText('No channels of this kind.');
    await userEvent.type(screen.getByLabelText('Email address'), 'oncall@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('cell', { name: 'oncall@example.com' })).toBeInTheDocument();
    expect(listChannels).toHaveBeenLastCalledWith('platform', { kind: 'email' });
  });

  it('reloads the filtered list after removing a channel', async () => {
    const deleteChannel = vi.fn().mockResolvedValue(undefined);
    const listChannels = vi.fn().mockResolvedValueOnce([makeSlackChannel()]).mockResolvedValue([]);
    setup({ deleteChannel, listChannels }, '/teams/platform/channels?kind=slack');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove #oncall' }));
    expect(await screen.findByText('No channels of this kind.')).toBeInTheDocument();
    expect(listChannels).toHaveBeenLastCalledWith('platform', { kind: 'slack' });
  });

  it('removes only after confirmation', async () => {
    const deleteChannel = vi.fn().mockResolvedValue(undefined);
    const listChannels = vi.fn().mockResolvedValueOnce([makeChannel()]).mockResolvedValue([]);
    setup({ deleteChannel, listChannels });
    const button = await screen.findByRole('button', { name: 'Remove oncall@example.com' });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(button);
    expect(deleteChannel).not.toHaveBeenCalled();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await userEvent.click(button);
    expect(deleteChannel).toHaveBeenCalledWith('platform', 1);
    expect(await screen.findByText('No channels yet.')).toBeInTheDocument();
  });
});
