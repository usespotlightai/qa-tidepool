import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { ApiError, type ApiClient } from '../api/client';
import userEvent from '@testing-library/user-event';
import { makeTestQueryClient, makeFakeClient, makeMaintenance, makeOnCall, makeRotation, makeService, makeServiceStats, makeSlo } from '../test-utils';
import { ServiceDetailPage } from './ServiceDetailPage';

function setup(overrides: Partial<ApiClient> = {}, route = '/services/1') {
  const client = makeFakeClient({ getService: vi.fn().mockResolvedValue(makeService({ priority: 2 })),
    getServiceRotation: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation for service')),
    getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation for service')),
    listMaintenance: vi.fn().mockResolvedValue([]),
    getServiceStats: vi.fn().mockResolvedValue(makeServiceStats()),
    getServiceSlo: vi.fn().mockResolvedValue(makeSlo()),
    listServiceIncidents: vi.fn().mockResolvedValue([]),
    listServiceAlerts: vi.fn().mockResolvedValue([]),
    ...overrides });
  render(
    <QueryClientProvider client={makeTestQueryClient()}>
<ApiProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/services/:id" element={<ServiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>
</QueryClientProvider>,
  );
  return client;
}

describe('ServiceDetailPage', () => {
  it('shows loading first', () => {
    setup({ getService: vi.fn().mockReturnValue(new Promise(() => {})) });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('titles the tab Service while loading, then the service name', async () => {
    setup();
    expect(document.title).toBe('Service · Tidepool');
    await screen.findByRole('heading', { name: 'api' });
    expect(document.title).toBe('api · Tidepool');
  });

  it('renders name, owner team and priority', async () => {
    const client = setup();
    expect(await screen.findByRole('heading', { name: 'api' })).toBeInTheDocument();
    expect(screen.getByText('platform')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(client.getService).toHaveBeenCalledWith(1);
  });

  it('renders the SLO target and escalation timeout', async () => {
    setup({ getService: vi.fn().mockResolvedValue(makeService({ slo_target: 99.5, escalation_timeout_minutes: 30 })) });
    const term = await screen.findByText('SLO target');
    expect(term.nextElementSibling).toHaveTextContent('99.5%');
    expect(screen.getByText('Escalation timeout').nextElementSibling).toHaveTextContent('30 min');
  });

  it('links the owner team to its channels page', async () => {
    setup();
    expect(await screen.findByRole('link', { name: 'Channels for platform' })).toHaveAttribute('href', '/teams/platform/channels');
  });

  it('encodes the team name in the channels link', async () => {
    setup({ getService: vi.fn().mockResolvedValue(makeService({ owner_team: 'data eng' })) });
    expect(await screen.findByRole('link', { name: 'Channels for data eng' })).toHaveAttribute('href', '/teams/data%20eng/channels');
  });

  it('shows not-found on a 404', async () => {
    setup({ getService: vi.fn().mockRejectedValue(new ApiError(404, 'nope')) }, '/services/9');
    expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to services' })).toHaveAttribute('href', '/services');
  });

  it('shows not-found for a non-numeric id without calling the API', async () => {
    const client = setup({}, '/services/abc');
    expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
    expect(client.getService).not.toHaveBeenCalled();
  });

  it('shows an alert on other errors', async () => {
    setup({ getService: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  describe('on-call section', () => {
    it('shows who is on call and marks the current person in the rotation', async () => {
      const client = setup({
        getServiceRotation: vi.fn().mockResolvedValue(makeRotation()),
        getServiceOnCall: vi.fn().mockResolvedValue(makeOnCall()),
      });
      expect(await screen.findByRole('heading', { name: 'On call now' })).toBeInTheDocument();
      const now = screen.getByRole('heading', { name: 'On call now' }).parentElement as HTMLElement;
      expect(now).toHaveTextContent('Grace');
      expect(now).toHaveTextContent('grace@example.com');
      expect(now).toHaveTextContent('Shift: 2026-11-23 to 2026-11-30, handover at 00:00 UTC');
      const items = within(screen.getByRole('list')).getAllByRole('listitem');
      expect(items.map((li) => li.textContent)).toEqual([
        'Ada, ada@example.com',
        'Grace, grace@example.com (on call)',
        'Linus, linus@example.com',
      ]);
      expect(items.filter((li) => li.getAttribute('aria-current') === 'true')).toEqual([items[1]]);
      expect(screen.getByText('Handover every Monday, 00:00 UTC')).toBeInTheDocument();
      expect(client.getServiceRotation).toHaveBeenCalledWith(1);
      expect(client.getServiceOnCall).toHaveBeenCalledWith(1);
    });

    it('shows an empty state when there is no rotation', async () => {
      const client = setup();
      expect(await screen.findByText('No on-call rotation set')).toBeInTheDocument();
      expect(client.getServiceOnCall).not.toHaveBeenCalled();
    });

    it('shows the start date when the rotation has not started', async () => {
      setup({
        getServiceRotation: vi.fn().mockResolvedValue(makeRotation({ start_date: '2026-12-01' })),
        getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(404, 'rotation has not started')),
      });
      expect(await screen.findByText('Rotation starts on 2026-12-01')).toBeInTheDocument();
      expect(screen.getAllByRole('listitem')).toHaveLength(3);
      expect(screen.queryByText(/\(on call\)/)).not.toBeInTheDocument();
    });

    it('shows loading inside the section while the heading is visible', async () => {
      setup({ getServiceRotation: vi.fn().mockReturnValue(new Promise(() => {})) });
      expect(await screen.findByRole('heading', { name: 'On-call' })).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'On-call' })).getByRole('status')).toHaveTextContent('Loading');
    });

    it.each([
      ['rotation', { getServiceRotation: vi.fn().mockRejectedValue(new Error('boom')) }],
      [
        'on-call',
        {
          getServiceRotation: vi.fn().mockResolvedValue(makeRotation()),
          getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(500, 'server down')),
        },
      ],
      ['stats', { getServiceStats: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) }],
      ['slo', { getServiceSlo: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) }],
      ['alerts', { listServiceAlerts: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) }],
      ['recent incidents', { listServiceIncidents: vi.fn().mockRejectedValue(new ApiError(500, 'server down')) }],
    ])('shows an alert but keeps the page when the %s call fails', async (_name, overrides) => {
      setup(overrides);
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'api' })).toBeInTheDocument();
      expect(screen.getByText('platform')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
    });
  });
  describe('maintenance section', () => {
    const region = () => within(screen.getByRole('region', { name: 'Maintenance' }));

    async function fillForm(user: ReturnType<typeof userEvent.setup>, title = 'Upgrade') {
      await user.type(region().getByLabelText('Title'), title);
      await user.type(region().getByLabelText('Description'), 'why');
      await user.type(region().getByLabelText('Start (UTC)'), '2026-12-01T02:00');
      await user.type(region().getByLabelText('End (UTC)'), '2026-12-01T04:00');
    }

    it('lists upcoming and active first, then history, with badges and cancel buttons', async () => {
      const client = setup({
        listMaintenance: vi.fn().mockResolvedValue([
          makeMaintenance({ id: 1, title: 'Old', state: 'completed', starts_at: '2026-11-01T01:00:00.000Z', ends_at: '2026-11-01T02:00:00.000Z' }),
          makeMaintenance({ id: 2, title: 'Later', description: 'big one', starts_at: '2026-12-05T01:00:00.000Z', ends_at: '2026-12-05T03:00:00.000Z' }),
          makeMaintenance({ id: 3, title: 'Now', state: 'active', starts_at: '2026-11-30T01:00:00.000Z', ends_at: '2026-11-30T23:00:00.000Z' }),
          makeMaintenance({ id: 4, title: 'Nope', state: 'canceled', starts_at: '2026-11-10T01:00:00.000Z', ends_at: '2026-11-10T02:00:00.000Z' }),
        ]),
      });
      expect(await screen.findByRole('heading', { name: 'Upcoming and active' })).toBeInTheDocument();
      expect(client.listMaintenance).toHaveBeenCalledWith(1);
      const lists = region().getAllByRole('list');
      expect(lists).toHaveLength(2);
      const titles = (l: HTMLElement) => within(l).getAllByRole('listitem').map((li) => li.querySelector('strong')?.textContent);
      expect(titles(lists[0] as HTMLElement)).toEqual(['Now', 'Later']);
      expect(titles(lists[1] as HTMLElement)).toEqual(['Nope', 'Old']);
      const later = within(lists[0] as HTMLElement).getAllByRole('listitem')[1] as HTMLElement;
      expect(later).toHaveTextContent('big one');
      expect(later).toHaveTextContent('2026-12-05 01:00 UTC – 2026-12-05 03:00 UTC');
      expect(later).toHaveTextContent('scheduled');
      expect(region().getByRole('button', { name: 'Cancel Now' })).toBeInTheDocument();
      expect(region().getByRole('button', { name: 'Cancel Later' })).toBeInTheDocument();
      expect(region().queryByRole('button', { name: 'Cancel Old' })).not.toBeInTheDocument();
      expect(region().queryByRole('button', { name: 'Cancel Nope' })).not.toBeInTheDocument();
    });

    it('shows an empty state and still offers the form', async () => {
      setup();
      expect(await screen.findByText('No maintenance windows')).toBeInTheDocument();
      expect(region().getByRole('button', { name: 'Schedule' })).toBeInTheDocument();
    });

    it('shows an alert when the list fails', async () => {
      setup({ listMaintenance: vi.fn().mockRejectedValue(new Error('list broke')) });
      await screen.findByRole('heading', { name: 'Maintenance' });
      expect(await region().findByRole('alert')).toHaveTextContent('list broke');
    });

    it('creates a window with UTC timestamps, clears the form and refetches', async () => {
      const user = userEvent.setup();
      const created = makeMaintenance({ title: 'Upgrade' });
      const listMaintenance = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([created]);
      const client = setup({ listMaintenance, createMaintenance: vi.fn().mockResolvedValue(created) });
      await screen.findByText('No maintenance windows');
      await fillForm(user);
      await user.click(region().getByRole('button', { name: 'Schedule' }));
      await waitFor(() => expect(listMaintenance).toHaveBeenCalledTimes(2));
      expect(client.createMaintenance).toHaveBeenCalledWith(1, {
        title: 'Upgrade',
        description: 'why',
        starts_at: '2026-12-01T02:00:00.000Z',
        ends_at: '2026-12-01T04:00:00.000Z',
      });
      expect(await region().findByRole('button', { name: 'Cancel Upgrade' })).toBeInTheDocument();
      expect(region().getByLabelText('Title')).toHaveValue('');
    });

    it('shows a 409 overlap message inline and keeps the values', async () => {
      const user = userEvent.setup();
      setup({ createMaintenance: vi.fn().mockRejectedValue(new ApiError(409, 'maintenance window overlaps window 3')) });
      await screen.findByText('No maintenance windows');
      await fillForm(user);
      await user.click(region().getByRole('button', { name: 'Schedule' }));
      expect(await region().findByRole('alert')).toHaveTextContent('maintenance window overlaps window 3');
      expect(region().getByLabelText('Title')).toHaveValue('Upgrade');
    });

    it('shows a 400 message inline', async () => {
      const user = userEvent.setup();
      setup({ createMaintenance: vi.fn().mockRejectedValue(new ApiError(400, 'invalid request: starts_at must not be in the past')) });
      await screen.findByText('No maintenance windows');
      await fillForm(user);
      await user.click(region().getByRole('button', { name: 'Schedule' }));
      expect(await region().findByRole('alert')).toHaveTextContent('starts_at must not be in the past');
    });

    it('cancels after confirmation and refetches', async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const listMaintenance = vi.fn().mockResolvedValueOnce([makeMaintenance({ id: 7 })]).mockResolvedValue([makeMaintenance({ id: 7, state: 'canceled' })]);
      const client = setup({ listMaintenance, cancelMaintenance: vi.fn().mockResolvedValue(makeMaintenance({ id: 7, state: 'canceled' })) });
      await screen.findByRole('heading', { name: 'Maintenance' });
      await user.click(await region().findByRole('button', { name: 'Cancel DB upgrade' }));
      expect(confirm).toHaveBeenCalledWith('Cancel maintenance window "DB upgrade"?');
      expect(client.cancelMaintenance).toHaveBeenCalledWith(7);
      await waitFor(() => expect(listMaintenance).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(region().queryByRole('button', { name: 'Cancel DB upgrade' })).not.toBeInTheDocument());
      confirm.mockRestore();
    });

    it('does nothing when the confirmation is declined', async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const client = setup({ listMaintenance: vi.fn().mockResolvedValue([makeMaintenance()]), cancelMaintenance: vi.fn() });
      await screen.findByRole('heading', { name: 'Maintenance' });
      await user.click(await region().findByRole('button', { name: 'Cancel DB upgrade' }));
      expect(client.cancelMaintenance).not.toHaveBeenCalled();
      confirm.mockRestore();
    });

    it('shows a cancel failure inline', async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      setup({
        listMaintenance: vi.fn().mockResolvedValue([makeMaintenance()]),
        cancelMaintenance: vi.fn().mockRejectedValue(new ApiError(409, 'maintenance window 1 is already canceled')),
      });
      await screen.findByRole('heading', { name: 'Maintenance' });
      await user.click(await region().findByRole('button', { name: 'Cancel DB upgrade' }));
      expect(await region().findByRole('alert')).toHaveTextContent('already canceled');
      confirm.mockRestore();
    });

    describe('editing a window', () => {
      const scheduled = makeMaintenance({ id: 5, title: 'DB upgrade', description: 'big one', starts_at: '2026-12-05T01:00:00.000Z', ends_at: '2026-12-05T03:00:00.000Z' });
      const editForm = () => within(region().getByRole('form', { name: 'Edit DB upgrade' }));

      it('offers Edit only for scheduled windows', async () => {
        setup({
          listMaintenance: vi.fn().mockResolvedValue([
            makeMaintenance({ id: 1, title: 'Later' }),
            makeMaintenance({ id: 2, title: 'Now', state: 'active' }),
            makeMaintenance({ id: 3, title: 'Old', state: 'completed' }),
            makeMaintenance({ id: 4, title: 'Nope', state: 'canceled' }),
          ]),
        });
        expect(await screen.findByRole('button', { name: 'Edit Later' })).toBeInTheDocument();
        expect(region().queryByRole('button', { name: 'Edit Now' })).not.toBeInTheDocument();
        expect(region().queryByRole('button', { name: 'Edit Old' })).not.toBeInTheDocument();
        expect(region().queryByRole('button', { name: 'Edit Nope' })).not.toBeInTheDocument();
      });

      it('opens a form prefilled with the title, description and UTC times', async () => {
        const user = userEvent.setup();
        setup({ listMaintenance: vi.fn().mockResolvedValue([scheduled]) });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        expect(editForm().getByLabelText('Title')).toHaveValue('DB upgrade');
        expect(editForm().getByLabelText('Description')).toHaveValue('big one');
        expect(editForm().getByLabelText('Start (UTC)')).toHaveValue('2026-12-05T01:00');
        expect(editForm().getByLabelText('End (UTC)')).toHaveValue('2026-12-05T03:00');
        expect(region().queryByRole('button', { name: 'Edit DB upgrade' })).not.toBeInTheDocument();
      });

      it('sends only the changed fields, refetches and closes the form', async () => {
        const user = userEvent.setup();
        const updated = { ...scheduled, title: 'DB upgrade v2', ends_at: '2026-12-05T04:30:00.000Z' };
        const listMaintenance = vi.fn().mockResolvedValueOnce([scheduled]).mockResolvedValue([updated]);
        const client = setup({ listMaintenance, updateMaintenance: vi.fn().mockResolvedValue(updated) });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        await user.type(editForm().getByLabelText('Title'), ' v2 ');
        const end = editForm().getByLabelText('End (UTC)');
        await user.clear(end);
        await user.type(end, '2026-12-05T04:30');
        await user.click(editForm().getByRole('button', { name: 'Save' }));
        expect(client.updateMaintenance).toHaveBeenCalledWith(5, { title: 'DB upgrade v2', ends_at: '2026-12-05T04:30:00.000Z' });
        await waitFor(() => expect(listMaintenance).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(region().queryByRole('form')).not.toBeInTheDocument());
        expect(await region().findByText('DB upgrade v2')).toBeInTheDocument();
      });

      it('does not call the API when nothing changed', async () => {
        const user = userEvent.setup();
        const client = setup({ listMaintenance: vi.fn().mockResolvedValue([scheduled]), updateMaintenance: vi.fn() });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        await user.click(editForm().getByRole('button', { name: 'Save' }));
        expect(client.updateMaintenance).not.toHaveBeenCalled();
        expect(region().queryByRole('form')).not.toBeInTheDocument();
      });

      it('does not send a time whose seconds the form cannot show', async () => {
        const user = userEvent.setup();
        const withSeconds = { ...scheduled, starts_at: '2026-12-05T01:00:30.000Z' };
        const client = setup({ listMaintenance: vi.fn().mockResolvedValue([withSeconds]), updateMaintenance: vi.fn().mockResolvedValue(withSeconds) });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        await user.type(editForm().getByLabelText('Description'), '!');
        await user.click(editForm().getByRole('button', { name: 'Save' }));
        expect(client.updateMaintenance).toHaveBeenCalledWith(5, { description: 'big one!' });
      });

      it('shows a 409 overlap inline, keeps the input and refetches', async () => {
        const user = userEvent.setup();
        const listMaintenance = vi.fn().mockResolvedValue([scheduled]);
        setup({ listMaintenance, updateMaintenance: vi.fn().mockRejectedValue(new ApiError(409, 'maintenance window overlaps window 3')) });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        await user.type(editForm().getByLabelText('Title'), ' v2');
        await user.click(editForm().getByRole('button', { name: 'Save' }));
        expect(await editForm().findByRole('alert')).toHaveTextContent('maintenance window overlaps window 3');
        expect(editForm().getByLabelText('Title')).toHaveValue('DB upgrade v2');
        await waitFor(() => expect(listMaintenance).toHaveBeenCalledTimes(2));
        expect(editForm().getByRole('button', { name: 'Save' })).toBeEnabled();
      });

      it('shows a 400 inline and keeps the form open', async () => {
        const user = userEvent.setup();
        const listMaintenance = vi.fn().mockResolvedValue([scheduled]);
        setup({ listMaintenance, updateMaintenance: vi.fn().mockRejectedValue(new ApiError(400, 'invalid request: starts_at must not be in the past')) });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        const start = editForm().getByLabelText('Start (UTC)');
        await user.clear(start);
        await user.type(start, '2020-01-01T00:00');
        await user.click(editForm().getByRole('button', { name: 'Save' }));
        expect(await editForm().findByRole('alert')).toHaveTextContent('starts_at must not be in the past');
        expect(editForm().getByLabelText('Start (UTC)')).toHaveValue('2020-01-01T00:00');
        expect(listMaintenance).toHaveBeenCalledTimes(1);
      });

      it('closes on Cancel without calling the API', async () => {
        const user = userEvent.setup();
        const confirm = vi.spyOn(window, 'confirm');
        const client = setup({ listMaintenance: vi.fn().mockResolvedValue([scheduled]), updateMaintenance: vi.fn(), cancelMaintenance: vi.fn() });
        await user.click(await screen.findByRole('button', { name: 'Edit DB upgrade' }));
        await user.click(editForm().getByRole('button', { name: 'Cancel' }));
        expect(region().queryByRole('form')).not.toBeInTheDocument();
        expect(client.updateMaintenance).not.toHaveBeenCalled();
        expect(client.cancelMaintenance).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(region().getByRole('button', { name: 'Edit DB upgrade' })).toBeInTheDocument();
        confirm.mockRestore();
      });
    });
  });
});
