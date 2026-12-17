import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { WebhookPingResult } from '../api/types';
import { TIME_ZONE_STORAGE_KEY } from '../TimeZoneContext';
import { makeAttempt, makeDelivery, makeFakeClient, makeWebhook, renderWithProviders } from '../test-utils';
import { WebhookDeliveriesPage } from './WebhookDeliveriesPage';

function renderPage(client = makeFakeClient(), route = '/notifications/1') {
  return renderWithProviders(
    <Routes>
      <Route path="/notifications/:id" element={<WebhookDeliveriesPage />} />
    </Routes>,
    { route, client },
  );
}

function setup(overrides: Parameters<typeof makeFakeClient>[0] = {}) {
  const client = makeFakeClient({
    getWebhook: vi.fn().mockResolvedValue(makeWebhook()),
    listWebhookDeliveries: vi.fn().mockResolvedValue([]),
    ...overrides,
  });
  renderPage(client);
  return client;
}

const pingResult = (over: Partial<WebhookPingResult['attempt']> = {}): WebhookPingResult => ({
  delivery: { id: 9, event_id: 3, subscription_id: 1, status: 'succeeded', attempt_count: 1, next_attempt_at: null, created_at: '', updated_at: '' },
  attempt: { id: 1, delivery_id: 9, attempt: 1, started_at: '', duration_ms: 42, status_code: 200, error: null, succeeded: 1, ...over },
});

describe('WebhookDeliveriesPage', () => {
  it('renders the subscription header and empty state', async () => {
    setup({ getWebhook: vi.fn().mockResolvedValue(makeWebhook({ description: 'prod hook', paused: true })) });
    expect(await screen.findByRole('heading', { name: 'https://example.com/hook' })).toBeInTheDocument();
    expect(screen.getByText('incident.created', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('prod hook')).toBeInTheDocument();
    expect(screen.getByText('paused')).toBeInTheDocument();
    expect(await screen.findByText('No deliveries yet.')).toBeInTheDocument();
  });

  it('shows not found for a 404 and for a bad id', async () => {
    const getWebhook = vi.fn().mockRejectedValue(new ApiError(404, 'webhook 1 not found'));
    renderPage(makeFakeClient({ getWebhook }));
    expect(await screen.findByRole('heading', { name: 'Subscription not found' })).toBeInTheDocument();
  });

  it('shows not found for a bad id without calling the API', async () => {
    const client = makeFakeClient();
    renderPage(client, '/notifications/abc');
    expect(await screen.findByRole('heading', { name: 'Subscription not found' })).toBeInTheDocument();
    expect(client.getWebhook).not.toHaveBeenCalled();
  });

  it('shows an alert when the subscription fails to load', async () => {
    renderPage(makeFakeClient({ getWebhook: vi.fn().mockRejectedValue(new Error('boom')) }));
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('shows an alert when the log fails to load', async () => {
    setup({ listWebhookDeliveries: vi.fn().mockRejectedValue(new Error('log down')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('log down');
    expect(screen.queryByText('No deliveries yet.')).not.toBeInTheDocument();
  });

  it('lists deliveries with badge, event, attempts and next attempt for pending only', async () => {
    setup({
      listWebhookDeliveries: vi.fn().mockResolvedValue([
        makeDelivery({ id: 3, status: 'pending', attempt_count: 2, next_attempt_at: '2026-11-30T12:00:00.000Z', event: { id: 1, type: 'budget.alert', created_at: '' } }),
        makeDelivery({ id: 2, status: 'failed', attempt_count: 1 }),
      ]),
    });
    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('pending')).toBeInTheDocument();
    expect(items[0]).toHaveTextContent('budget.alert');
    expect(items[0]).toHaveTextContent('2 attempts');
    expect(items[0]).toHaveTextContent('Next attempt');
    expect(within(items[1]!).getByText('failed')).toBeInTheDocument();
    expect(items[1]).toHaveTextContent('1 attempt');
    expect(items[1]).not.toHaveTextContent('Next attempt');
  });

  it('expands attempts', async () => {
    setup({
      listWebhookDeliveries: vi.fn().mockResolvedValue([
        makeDelivery({ id: 3, status: 'failed', attempts: [makeAttempt({ status_code: 500, duration_ms: 77, error: null, succeeded: false }), makeAttempt({ id: 2, attempt: 2, status_code: null, error: 'timeout', succeeded: false })] }),
      ]),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Attempts for delivery 3' }));
    expect(screen.getByText(/Attempt 1: status 500, 77 ms/)).toBeInTheDocument();
    expect(screen.getByText(/Attempt 2: no response.*error: timeout/)).toBeInTheDocument();
  });

  it('shows creation and attempt start times in the selected time zone', async () => {
    window.localStorage.setItem(TIME_ZONE_STORAGE_KEY, 'Europe/Berlin');
    try {
      setup({
        listWebhookDeliveries: vi.fn().mockResolvedValue([
          makeDelivery({ id: 3, status: 'failed', created_at: '2026-11-30T10:00:00.000Z', attempts: [makeAttempt({ started_at: '2026-11-30T10:05:07.000Z' })] }),
        ]),
      });
      const item = (await screen.findByText(/Created/)).closest('li') as HTMLElement;
      expect(item).toHaveTextContent(/Created .*11:00:00/);
      await userEvent.click(screen.getByRole('button', { name: 'Attempts for delivery 3' }));
      expect(within(item).getByText(/Attempt 1:.*started .*11:05:07/)).toBeInTheDocument();
    } finally {
      window.localStorage.removeItem(TIME_ZONE_STORAGE_KEY);
    }
  });

  it('filters by status and resets the list', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce([makeDelivery({ id: 3 })])
      .mockResolvedValueOnce([makeDelivery({ id: 2, status: 'failed' })]);
    setup({ listWebhookDeliveries: list });
    await screen.findByText('succeeded');
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'failed');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, { status: 'failed' }));
    expect(await screen.findByText('failed')).toBeInTheDocument();
    expect(screen.queryByText('succeeded')).not.toBeInTheDocument();
  });

  it('filters by event type, combined with status, and resets the list', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce([makeDelivery({ id: 3 })])
      .mockResolvedValueOnce([makeDelivery({ id: 2, status: 'pending', event: { id: 2, type: 'incident.escalated', created_at: '' } })])
      .mockResolvedValueOnce([]);
    setup({ listWebhookDeliveries: list });
    await screen.findByText('succeeded');
    await userEvent.selectOptions(screen.getByLabelText('Event type'), 'incident.escalated');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, { event_type: 'incident.escalated' }));
    expect(await screen.findByText('pending')).toBeInTheDocument();
    expect(screen.queryByText('succeeded')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'failed');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, { status: 'failed', event_type: 'incident.escalated' }));
    expect(await screen.findByText('No deliveries match these filters.')).toBeInTheDocument();
  });

  it('offers webhook.ping as an event type', async () => {
    setup({ listWebhookDeliveries: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByRole('option', { name: 'webhook.ping' })).toBeInTheDocument();
  });

  it('does not prepend a redelivery of another event type to a filtered list', async () => {
    const escalated = makeDelivery({ id: 3, event: { id: 1, type: 'incident.escalated', created_at: '' } });
    const redeliver = vi.fn().mockResolvedValue(makeDelivery({ id: 8, event: { id: 5, type: 'budget.alert', created_at: '' } }));
    setup({ listWebhookDeliveries: vi.fn().mockResolvedValue([escalated]), redeliverWebhook: redeliver });
    await screen.findByText('incident.escalated', { selector: 'strong' });
    await userEvent.selectOptions(screen.getByLabelText('Event type'), 'incident.escalated');
    await userEvent.click(await screen.findByRole('button', { name: 'Redeliver delivery 3' }));
    await waitFor(() => expect(redeliver).toHaveBeenCalled());
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('loads more with the last id as cursor and hides the button on a short page', async () => {
    const full = Array.from({ length: 50 }, (_, i) => makeDelivery({ id: 100 - i }));
    const list = vi.fn().mockResolvedValueOnce(full).mockResolvedValueOnce([makeDelivery({ id: 40 })]);
    setup({ listWebhookDeliveries: list });
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, { before: 51 }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(51));
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('hides Load more when the first page is short', async () => {
    setup({ listWebhookDeliveries: vi.fn().mockResolvedValue([makeDelivery()]) });
    await screen.findByText('succeeded');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('redelivers and prepends the new delivery', async () => {
    const redeliver = vi.fn().mockResolvedValue(makeDelivery({ id: 8, status: 'pending', attempt_count: 0, next_attempt_at: '2026-11-30T12:00:00.000Z' }));
    setup({ listWebhookDeliveries: vi.fn().mockResolvedValue([makeDelivery({ id: 3 })]), redeliverWebhook: redeliver });
    await userEvent.click(await screen.findByRole('button', { name: 'Redeliver delivery 3' }));
    expect(redeliver).toHaveBeenCalledWith(1, 3);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(within(screen.getAllByRole('listitem')[0]!).getByText('pending')).toBeInTheDocument();
  });

  it('replaces a taken-over pending delivery in place instead of duplicating it', async () => {
    const pending = makeDelivery({ id: 3, status: 'pending', attempt_count: 1, next_attempt_at: '2026-11-30T14:00:00.000Z' });
    const redeliver = vi.fn().mockResolvedValue({ ...pending, next_attempt_at: '2026-11-30T12:00:00.000Z' });
    setup({ listWebhookDeliveries: vi.fn().mockResolvedValue([pending]), redeliverWebhook: redeliver });
    await userEvent.click(await screen.findByRole('button', { name: 'Redeliver delivery 3' }));
    await waitFor(() => expect(redeliver).toHaveBeenCalledWith(1, 3));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Redeliver delivery 3' })).toHaveLength(1));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('disables redeliver with a hint while paused', async () => {
    setup({
      getWebhook: vi.fn().mockResolvedValue(makeWebhook({ paused: true })),
      listWebhookDeliveries: vi.fn().mockResolvedValue([makeDelivery({ id: 3 })]),
    });
    expect(await screen.findByRole('button', { name: 'Redeliver delivery 3' })).toBeDisabled();
    expect(screen.getByText('Resume the subscription to redeliver')).toBeInTheDocument();
  });

  it('surfaces a 409 from redeliver and refreshes the subscription', async () => {
    const getWebhook = vi.fn().mockResolvedValueOnce(makeWebhook()).mockResolvedValue(makeWebhook({ paused: true }));
    setup({
      getWebhook,
      listWebhookDeliveries: vi.fn().mockResolvedValue([makeDelivery({ id: 3 })]),
      redeliverWebhook: vi.fn().mockRejectedValue(new ApiError(409, 'webhook 1 is paused')),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Redeliver delivery 3' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('webhook 1 is paused');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Redeliver delivery 3' })).toBeDisabled());
    expect(screen.getByRole('alert')).toHaveTextContent('webhook 1 is paused');
  });

  it('shows the ping result inline and disables the button while in flight', async () => {
    let resolve: (r: WebhookPingResult) => void = () => undefined;
    const ping = vi.fn().mockReturnValue(new Promise<WebhookPingResult>((r) => (resolve = r)));
    setup({ pingWebhook: ping });
    const button = await screen.findByRole('button', { name: 'Send test ping' });
    await userEvent.click(button);
    expect(button).toBeDisabled();
    resolve(pingResult());
    expect(await screen.findByText(/Ping succeeded: status 200, 42 ms/)).toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(ping).toHaveBeenCalledWith(1);
  });

  it('shows a failed ping with its error', async () => {
    setup({ pingWebhook: vi.fn().mockResolvedValue(pingResult({ status_code: null, succeeded: 0, error: 'ECONNREFUSED' })) });
    await userEvent.click(await screen.findByRole('button', { name: 'Send test ping' }));
    expect(await screen.findByText(/Ping failed: no response, 42 ms, error: ECONNREFUSED/)).toBeInTheDocument();
  });

  it('shows an alert when the ping request throws', async () => {
    setup({ pingWebhook: vi.fn().mockRejectedValue(new ApiError(500, 'ping delivery could not be sent')) });
    await userEvent.click(await screen.findByRole('button', { name: 'Send test ping' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ping delivery could not be sent');
  });
});
