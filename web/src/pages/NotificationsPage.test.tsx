import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { makeFakeClient, makeService, makeWebhook, renderWithProviders } from '../test-utils';
import { NotificationsPage } from './NotificationsPage';

afterEach(() => vi.restoreAllMocks());

function setup(overrides = {}, route?: string) {
  const client = makeFakeClient({
    listServices: vi.fn().mockResolvedValue([makeService({ id: 2, name: 'db' })]),
    listWebhooks: vi.fn().mockResolvedValue([]),
    ...overrides,
  });
  renderWithProviders(<NotificationsPage />, { client, route });
  return client;
}

describe('NotificationsPage', () => {
  it('lists subscriptions', async () => {
    setup({
      listWebhooks: vi.fn().mockResolvedValue([
        makeWebhook({ description: 'pager bridge', event_types: ['incident.created', 'budget.alert'] }),
        makeWebhook({ id: 2, url: 'https://b.test/h', service_id: 2, paused: true }),
      ]),
    });
    expect(await screen.findByText('https://example.com/hook')).toBeInTheDocument();
    expect(screen.getByText('incident.created, budget.alert')).toBeInTheDocument();
    expect(screen.getByText('pager bridge')).toBeInTheDocument();
    const first = screen.getByText('https://example.com/hook').closest('tr')!;
    expect(within(first).getByText('All services')).toBeInTheDocument();
    const row = screen.getByText('https://b.test/h').closest('tr')!;
    expect(within(row).getByText('db')).toBeInTheDocument();
    expect(within(row).getByText('paused')).toBeInTheDocument();
  });

  describe('status filter', () => {
    const both = () => ({
      listWebhooks: vi.fn().mockResolvedValue([
        makeWebhook({ id: 1, url: 'https://active.test/h' }),
        makeWebhook({ id: 2, url: 'https://paused.test/h', paused: true }),
      ]),
    });

    it('shows all subscriptions by default', async () => {
      setup(both());
      expect(await screen.findByText('https://active.test/h')).toBeInTheDocument();
      expect(screen.getByText('https://paused.test/h')).toBeInTheDocument();
      expect(screen.getByLabelText('Status')).toHaveValue('');
    });

    it('filters to paused and to active', async () => {
      const user = userEvent.setup();
      setup(both());
      await screen.findByText('https://active.test/h');
      await user.selectOptions(screen.getByLabelText('Status'), 'paused');
      expect(screen.queryByText('https://active.test/h')).not.toBeInTheDocument();
      expect(screen.getByText('https://paused.test/h')).toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText('Status'), 'active');
      expect(screen.getByText('https://active.test/h')).toBeInTheDocument();
      expect(screen.queryByText('https://paused.test/h')).not.toBeInTheDocument();
    });

    it('reads the filter from the URL', async () => {
      setup(both(), '/?status=paused');
      expect(await screen.findByText('https://paused.test/h')).toBeInTheDocument();
      expect(screen.queryByText('https://active.test/h')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Status')).toHaveValue('paused');
    });

    it('treats an unknown status as All', async () => {
      setup(both(), '/?status=bogus');
      expect(await screen.findByText('https://active.test/h')).toBeInTheDocument();
      expect(screen.getByText('https://paused.test/h')).toBeInTheDocument();
    });

    it('says so when the filter matches nothing, keeping the select', async () => {
      setup({ listWebhooks: vi.fn().mockResolvedValue([makeWebhook()]) }, '/?status=paused');
      expect(await screen.findByText('No paused subscriptions.')).toBeInTheDocument();
      expect(screen.getByLabelText('Status')).toBeInTheDocument();
    });
  });

  describe('service filter', () => {
    const mixed = () => ({
      listServices: vi.fn().mockResolvedValue([makeService({ id: 2, name: 'db' }), makeService({ id: 3, name: 'web' })]),
      listWebhooks: vi.fn().mockResolvedValue([
        makeWebhook({ id: 1, url: 'https://db.test/h', service_id: 2 }),
        makeWebhook({ id: 2, url: 'https://web.test/h', service_id: 3, paused: true }),
        makeWebhook({ id: 3, url: 'https://any.test/h', service_id: null }),
        makeWebhook({ id: 4, url: 'https://db-paused.test/h', service_id: 2, paused: true }),
      ]),
    });

    it('filters to one service and keeps it in the URL', async () => {
      const user = userEvent.setup();
      setup(mixed());
      await screen.findByText('https://db.test/h');
      await user.selectOptions(screen.getByLabelText('Service filter'), 'db');
      expect(screen.getByText('https://db.test/h')).toBeInTheDocument();
      expect(screen.getByText('https://db-paused.test/h')).toBeInTheDocument();
      expect(screen.queryByText('https://web.test/h')).not.toBeInTheDocument();
      expect(screen.queryByText('https://any.test/h')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Service filter')).toHaveValue('2');
    });

    it('preselects from ?service_id=', async () => {
      setup(mixed(), '/?service_id=3');
      expect(await screen.findByText('https://web.test/h')).toBeInTheDocument();
      expect(screen.getByLabelText('Service filter')).toHaveValue('3');
      expect(screen.queryByText('https://db.test/h')).not.toBeInTheDocument();
    });

    it('shows only all-service subscriptions for service_id=all', async () => {
      setup(mixed(), '/?service_id=all');
      expect(await screen.findByText('https://any.test/h')).toBeInTheDocument();
      expect(screen.queryByText('https://db.test/h')).not.toBeInTheDocument();
    });

    it('combines with the status filter', async () => {
      setup(mixed(), '/?service_id=2&status=paused');
      expect(await screen.findByText('https://db-paused.test/h')).toBeInTheDocument();
      expect(screen.queryByText('https://db.test/h')).not.toBeInTheDocument();
      expect(screen.queryByText('https://web.test/h')).not.toBeInTheDocument();
    });

    it('ignores an invalid service_id', async () => {
      setup(mixed(), '/?service_id=abc');
      expect(await screen.findByText('https://db.test/h')).toBeInTheDocument();
      expect(screen.getByText('https://web.test/h')).toBeInTheDocument();
      expect(screen.getByLabelText('Service filter')).toHaveValue('');
    });

    it('keeps filtering on an unknown service id', async () => {
      setup(mixed(), '/?service_id=99');
      expect(await screen.findByText('No subscriptions match the filters.')).toBeInTheDocument();
      expect(await screen.findByRole('option', { name: 'Service #99' })).toBeInTheDocument();
      expect(screen.getByLabelText('Service filter')).toHaveValue('99');
    });
  });

  it('links each row to its delivery log', async () => {
    setup({ listWebhooks: vi.fn().mockResolvedValue([makeWebhook({ id: 7 })]) });
    const link = await screen.findByRole('link', { name: 'Deliveries https://example.com/hook' });
    expect(link).toHaveAttribute('href', '/notifications/7');
  });

  it('shows the empty state', async () => {
    setup();
    expect(await screen.findByText('No subscriptions yet.')).toBeInTheDocument();
  });

  it('shows a load error', async () => {
    setup({ listWebhooks: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('creates a subscription and shows the secret once', async () => {
    const user = userEvent.setup();
    const created = { ...makeWebhook({ id: 3 }), secret: 'abcd1234secret' };
    const createWebhook = vi.fn().mockResolvedValue(created);
    const listWebhooks = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([makeWebhook({ id: 3 })]);
    setup({ createWebhook, listWebhooks });
    await screen.findByText('No subscriptions yet.');
    await user.type(screen.getByLabelText('URL'), ' https://x.test/h ');
    await user.click(screen.getByLabelText('budget.alert'));
    await user.click(screen.getByLabelText('incident.created'));
    await user.selectOptions(screen.getByLabelText('Service'), 'db');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(createWebhook).toHaveBeenCalledWith({
      url: 'https://x.test/h',
      event_types: ['incident.created', 'budget.alert'],
      service_id: 2,
      description: '',
    });
    expect(await screen.findByText('abcd1234secret')).toBeInTheDocument();
    expect(screen.getByText(/will not be shown again/)).toBeInTheDocument();
    expect(await screen.findByText('https://example.com/hook')).toBeInTheDocument();
    expect(listWebhooks).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('abcd1234secret')).not.toBeInTheDocument();
  });

  it('sends a supplied secret', async () => {
    const user = userEvent.setup();
    const createWebhook = vi.fn().mockResolvedValue({ ...makeWebhook(), secret: 'x'.repeat(16) });
    setup({ createWebhook });
    await screen.findByText('No subscriptions yet.');
    await user.type(screen.getByLabelText('URL'), 'https://x.test/h');
    await user.click(screen.getByLabelText('incident.created'));
    await user.type(screen.getByLabelText(/Secret/), 'y'.repeat(16));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(createWebhook).toHaveBeenCalledWith(expect.objectContaining({ secret: 'y'.repeat(16), service_id: null }));
  });

  it('requires an event type before calling the API', async () => {
    const user = userEvent.setup();
    const createWebhook = vi.fn();
    setup({ createWebhook });
    await screen.findByText('No subscriptions yet.');
    await user.type(screen.getByLabelText('URL'), 'https://x.test/h');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Select at least one event type');
    expect(createWebhook).not.toHaveBeenCalled();
  });

  it('shows a 400 inline and keeps the values', async () => {
    const user = userEvent.setup();
    const createWebhook = vi.fn().mockRejectedValue(new ApiError(400, 'Validation failed: url must be http or https'));
    setup({ createWebhook });
    await screen.findByText('No subscriptions yet.');
    await user.type(screen.getByLabelText('URL'), 'ftp://x.test');
    await user.click(screen.getByLabelText('incident.created'));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('url must be http or https');
    expect(screen.getByLabelText('URL')).toHaveValue('ftp://x.test');
    expect(screen.getByLabelText('incident.created')).toBeChecked();
  });

  it('pauses and resumes', async () => {
    const user = userEvent.setup();
    const pauseWebhook = vi.fn().mockResolvedValue(makeWebhook({ paused: true }));
    const resumeWebhook = vi.fn().mockResolvedValue(makeWebhook());
    const listWebhooks = vi
      .fn()
      .mockResolvedValueOnce([makeWebhook()])
      .mockResolvedValueOnce([makeWebhook({ paused: true })])
      .mockResolvedValue([makeWebhook()]);
    setup({ pauseWebhook, resumeWebhook, listWebhooks });
    await user.click(await screen.findByRole('button', { name: 'Pause https://example.com/hook' }));
    expect(pauseWebhook).toHaveBeenCalledWith(1);
    await user.click(await screen.findByRole('button', { name: 'Resume https://example.com/hook' }));
    expect(resumeWebhook).toHaveBeenCalledWith(1);
    expect(await screen.findByRole('button', { name: 'Pause https://example.com/hook' })).toBeInTheDocument();
  });

  it('deletes only after confirmation', async () => {
    const user = userEvent.setup();
    const deleteWebhook = vi.fn().mockResolvedValue(undefined);
    setup({ deleteWebhook, listWebhooks: vi.fn().mockResolvedValue([makeWebhook()]) });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const button = await screen.findByRole('button', { name: 'Delete https://example.com/hook' });
    await user.click(button);
    expect(deleteWebhook).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Delete https://example.com/hook' }));
    expect(confirm).toHaveBeenLastCalledWith('Delete subscription for https://example.com/hook?');
    expect(deleteWebhook).toHaveBeenCalledWith(1);
  });

  it('edits a subscription and shows a 400 inline', async () => {
    const user = userEvent.setup();
    const updateWebhook = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(400, 'Validation failed: url bad'))
      .mockResolvedValue(makeWebhook());
    setup({ updateWebhook, listWebhooks: vi.fn().mockResolvedValue([makeWebhook()]) });
    await user.click(await screen.findByRole('button', { name: 'Edit https://example.com/hook' }));
    const form = screen.getByRole('heading', { name: 'Edit subscription' }).closest('form')!;
    const url = within(form).getByLabelText('URL');
    await user.clear(url);
    await user.type(url, 'https://new.test/h');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('url bad');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(updateWebhook).toHaveBeenLastCalledWith(1, {
      url: 'https://new.test/h',
      event_types: ['incident.created'],
      service_id: null,
      description: '',
    });
    expect(screen.queryByRole('heading', { name: 'Edit subscription' })).not.toBeInTheDocument();
  });

  it('shows an alert when a mutation fails', async () => {
    const user = userEvent.setup();
    setup({
      pauseWebhook: vi.fn().mockRejectedValue(new Error('nope')),
      listWebhooks: vi.fn().mockResolvedValue([makeWebhook()]),
    });
    await user.click(await screen.findByRole('button', { name: 'Pause https://example.com/hook' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
  });
});
