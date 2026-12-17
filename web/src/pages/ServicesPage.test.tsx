import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeFakeClient, makeService, renderWithProviders } from '../test-utils';
import { ServicesPage } from './ServicesPage';

describe('ServicesPage', () => {
  it('shows loading, then rows', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data', priority: 5 })]),
    });
    renderWithProviders(<ServicesPage />, { client });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(await screen.findByText('db')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByText('data')).toBeInTheDocument();
    expect(within(table).getByText('platform')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Priority' })).toBeInTheDocument();
    const apiRow = screen.getByText('api').closest('tr') as HTMLElement;
    const dbRow = screen.getByText('db').closest('tr') as HTMLElement;
    expect(within(apiRow).getByText('3')).toBeInTheDocument();
    expect(within(dbRow).getByText('5')).toBeInTheDocument();
  });

  it('links each service name to its detail page', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })]),
    });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByRole('link', { name: 'db' })).toHaveAttribute('href', '/services/2');
  });

  it('links each owner team to its channels page', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })]),
    });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByRole('link', { name: 'platform' })).toHaveAttribute('href', '/teams/platform/channels');
    expect(screen.getByRole('link', { name: 'data' })).toHaveAttribute('href', '/teams/data/channels');
  });

  it('encodes the team name in the channels link', async () => {
    const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([makeService({ owner_team: 'data eng' })]) });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByRole('link', { name: 'data eng' })).toHaveAttribute('href', '/teams/data%20eng/channels');
  });

  describe('Show archived in the URL', () => {
    function render(route: string) {
      const listServices = vi.fn().mockResolvedValue([makeService()]);
      renderWithProviders(<ServicesPage />, { client: makeFakeClient({ listServices }), route });
      return listServices;
    }

    it('ticking puts archived=true in the URL, unticking removes it', async () => {
      const listServices = render('/services');
      await screen.findByText('api');
      const user = userEvent.setup();
      await user.click(screen.getByLabelText('Show archived'));
      expect(screen.getByTestId('location')).toHaveTextContent('/services?archived=true');
      await waitFor(() => expect(listServices).toHaveBeenLastCalledWith({ archived: true }));
      await user.click(screen.getByLabelText('Show archived'));
      expect(screen.getByTestId('location').textContent).toBe('/services');
      await waitFor(() => expect(listServices).toHaveBeenLastCalledWith({ archived: false }));
    });

    it('reads archived=true from the URL on load', async () => {
      const listServices = render('/services?archived=true');
      await screen.findByText('api');
      expect(screen.getByLabelText('Show archived')).toBeChecked();
      expect(listServices).toHaveBeenLastCalledWith({ archived: true });
    });

    it.each(['false', '1', ''])('treats archived=%s as unticked', async (v) => {
      const listServices = render(`/services?archived=${v}`);
      await screen.findByText('api');
      expect(screen.getByLabelText('Show archived')).not.toBeChecked();
      expect(listServices).toHaveBeenLastCalledWith({ archived: false });
    });

    it('keeps the other params when ticking', async () => {
      render('/services?team=platform&sort=name&dir=desc&q=ap');
      await screen.findByText('api');
      await userEvent.setup().click(screen.getByLabelText('Show archived'));
      const loc = screen.getByTestId('location').textContent ?? '';
      for (const part of ['team=platform', 'sort=name', 'dir=desc', 'q=ap', 'archived=true']) expect(loc).toContain(part);
    });

    it('keeps archived when a search term settles', async () => {
      render('/services?archived=true');
      await screen.findByText('api');
      await userEvent.setup().type(screen.getByRole('searchbox', { name: 'Search services' }), 'x');
      await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('q=x'));
      expect(screen.getByTestId('location').textContent).toContain('archived=true');
    });
  });

  it('hides archived services by default and shows them, badged, when toggled on', async () => {
    const listServices = vi
      .fn()
      .mockResolvedValueOnce([makeService()])
      .mockResolvedValue([makeService(), makeService({ id: 2, name: 'old', archived_at: '2026-01-01T00:00:00Z' })]);
    renderWithProviders(<ServicesPage />, { client: makeFakeClient({ listServices }) });
    await screen.findByText('api');
    expect(listServices).toHaveBeenLastCalledWith({ archived: false });
    expect(screen.queryByText('Archived')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByLabelText('Show archived'));
    const row = (await screen.findByText('old')).closest('tr') as HTMLElement;
    expect(listServices).toHaveBeenLastCalledWith({ archived: true });
    expect(within(row).getByText('Archived')).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByText('No services found.')).toBeInTheDocument();
  });

  it('shows the error state', async () => {
    const client = makeFakeClient({ listServices: vi.fn().mockRejectedValue(new Error('boom')) });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  describe('owner team filter', () => {
    function setup(route = '/services') {
      const listServices = vi.fn().mockResolvedValue([
        makeService(),
        makeService({ id: 2, name: 'db', owner_team: 'data' }),
        makeService({ id: 3, name: 'etl', owner_team: 'data' }),
        makeService({ id: 4, name: 'web', owner_team: 'Frontend' }),
      ]);
      renderWithProviders(<ServicesPage />, { route, client: makeFakeClient({ listServices }) });
      return { listServices };
    }
    const select = () => screen.getByRole('combobox', { name: 'Owner team' });
    const optionLabels = () => within(select()).getAllByRole('option').map((o) => o.textContent);
    const rowNames = () =>
      within(screen.getByRole('table'))
        .getAllByRole('row')
        .slice(1)
        .map((r) => within(within(r).getAllByRole('cell')[0] as HTMLElement).getByRole('link').textContent);

    it('lists All teams plus the distinct teams, sorted case-insensitively', async () => {
      setup();
      await screen.findByText('db');
      expect(optionLabels()).toEqual(['All teams', 'data', 'Frontend', 'platform']);
      expect(select()).toHaveValue('');
    });

    it('team links in the table do not change the filter options', async () => {
      setup();
      await screen.findByRole('link', { name: 'Frontend' });
      expect(optionLabels()).toEqual(['All teams', 'data', 'Frontend', 'platform']);
      expect(within(select()).queryAllByRole('link')).toEqual([]);
    });

    it('choosing a team hides the other rows and puts it in the URL', async () => {
      setup();
      await screen.findByText('db');
      await userEvent.setup().selectOptions(select(), 'data');
      expect(rowNames()).toEqual(['db', 'etl']);
      expect(screen.getByTestId('location')).toHaveTextContent('/services?team=data');
    });

    it('reads the team from the URL on load', async () => {
      setup('/services?team=data');
      await screen.findByText('db');
      expect(select()).toHaveValue('data');
      expect(rowNames()).toEqual(['db', 'etl']);
    });

    it('matches the team exactly and case-sensitively', async () => {
      setup('/services?team=Data');
      expect(await screen.findByText('No services found.')).toBeInTheDocument();
    });

    it('choosing All teams removes the param and shows every row', async () => {
      setup('/services?team=data');
      await screen.findByText('db');
      await userEvent.setup().selectOptions(select(), '');
      expect(rowNames()).toEqual(['api', 'db', 'etl', 'web']);
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/services$/);
    });

    it('keeps an unknown team selected, shows the empty state, and Clear filter resets it', async () => {
      setup('/services?team=ghost');
      expect(await screen.findByText('No services found.')).toBeInTheDocument();
      expect(select()).toHaveValue('ghost');
      expect(optionLabels()).toContain('ghost');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filter' }));
      expect(rowNames()).toEqual(['api', 'db', 'etl', 'web']);
      expect(select()).toHaveValue('');
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/services$/);
    });

    it('offers Clear filter when a team is set and there are no services at all', async () => {
      renderWithProviders(<ServicesPage />, {
        route: '/services?team=data',
        client: makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) }),
      });
      expect(await screen.findByText('No services found.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Clear filter' })).toBeInTheDocument();
    });

    it('filters in the browser: the API is called with archived only', async () => {
      const { listServices } = setup('/services?team=data');
      await screen.findByText('db');
      await userEvent.setup().selectOptions(select(), 'platform');
      await waitFor(() => expect(rowNames()).toEqual(['api']));
      expect(listServices).toHaveBeenCalledTimes(1);
      expect(listServices).toHaveBeenCalledWith({ archived: false });
    });
  });

  describe('search', () => {
    it('queries by name only after typing settles, and clearing drops q', async () => {
      const listServices = vi.fn().mockResolvedValue([makeService()]);
      renderWithProviders(<ServicesPage />, { client: makeFakeClient({ listServices }) });
      await screen.findByText('api');
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const box = screen.getByRole('searchbox', { name: 'Search services' });
        await user.type(box, 'pay');
        expect(listServices).toHaveBeenCalledTimes(1);
        await act(async () => void vi.advanceTimersByTime(300));
        expect(listServices).toHaveBeenLastCalledWith({ archived: false, q: 'pay' });
        await user.clear(box);
        await act(async () => void vi.advanceTimersByTime(300));
        expect(listServices).toHaveBeenLastCalledWith({ archived: false });
      } finally {
        vi.useRealTimers();
      }
    });

    it('pre-fills from ?q= and combines with the archived toggle', async () => {
      const listServices = vi.fn().mockResolvedValue([makeService({ name: 'payments' })]);
      renderWithProviders(<ServicesPage />, { client: makeFakeClient({ listServices }), route: '/services?q=pay' });
      expect(screen.getByRole('searchbox', { name: 'Search services' })).toHaveValue('pay');
      await screen.findByText('payments');
      expect(listServices).toHaveBeenLastCalledWith({ archived: false, q: 'pay' });
      await userEvent.setup().click(screen.getByLabelText('Show archived'));
      await vi.waitFor(() => expect(listServices).toHaveBeenLastCalledWith({ archived: true, q: 'pay' }));
    });

    it('says when nothing matches the term', async () => {
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) });
      renderWithProviders(<ServicesPage />, { client, route: '/services?q=zzz' });
      expect(await screen.findByText('No services match "zzz".')).toBeInTheDocument();
    });
  });

  describe('sorting', () => {
    const list = [
      makeService({ id: 1, name: 'beta', priority: 10 }),
      makeService({ id: 2, name: 'Alpha', priority: 9 }),
      makeService({ id: 3, name: 'gamma', priority: 9 }),
    ];
    function setup(route = '/services') {
      const listServices = vi.fn().mockResolvedValue(list);
      renderWithProviders(<ServicesPage />, { route, client: makeFakeClient({ listServices }) });
      return { listServices };
    }
    const names = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]?.textContent);

    it('keeps id order with no params', async () => {
      setup();
      await screen.findByText('beta');
      expect(names()).toEqual(['beta', 'Alpha', 'gamma']);
      expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'none');
      expect(screen.getByRole('columnheader', { name: 'Priority' })).toHaveAttribute('aria-sort', 'none');
    });

    it('cycles ascending, descending, default on Name', async () => {
      setup();
      await screen.findByText('beta');
      const user = userEvent.setup();
      const button = screen.getByRole('button', { name: 'Name' });
      await user.click(button);
      expect(names()).toEqual(['Alpha', 'beta', 'gamma']);
      expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'ascending');
      expect(screen.getByTestId('location')).toHaveTextContent('/services?sort=name&dir=asc');
      await user.click(screen.getByRole('button', { name: 'Name' }));
      expect(names()).toEqual(['gamma', 'beta', 'Alpha']);
      expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'descending');
      await user.click(screen.getByRole('button', { name: 'Name' }));
      expect(names()).toEqual(['beta', 'Alpha', 'gamma']);
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/services$/);
    });

    it('sorts priority numerically with ties by id', async () => {
      setup();
      await screen.findByText('beta');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Priority' }));
      expect(names()).toEqual(['Alpha', 'gamma', 'beta']);
    });

    it('renders a sort from the URL, including descending ties by id', async () => {
      setup('/services?sort=priority&dir=desc');
      await screen.findByText('beta');
      expect(names()).toEqual(['beta', 'Alpha', 'gamma']);
      expect(screen.getByRole('columnheader', { name: 'Priority' })).toHaveAttribute('aria-sort', 'descending');
    });

    it('falls back on invalid values', async () => {
      setup('/services?sort=bogus&dir=desc');
      await screen.findByText('beta');
      expect(names()).toEqual(['beta', 'Alpha', 'gamma']);
    });

    it('treats an invalid dir as ascending', async () => {
      setup('/services?sort=name&dir=sideways');
      await screen.findByText('beta');
      expect(names()).toEqual(['Alpha', 'beta', 'gamma']);
    });

    it('keeps q and team and sends no sort to the API', async () => {
      const { listServices } = setup('/services?q=a&team=platform');
      await screen.findByText('beta');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Name' }));
      const loc = screen.getByTestId('location').textContent ?? '';
      expect(loc).toContain('q=a');
      expect(loc).toContain('team=platform');
      expect(loc).toContain('sort=name');
      expect(listServices).toHaveBeenLastCalledWith({ archived: false, q: 'a' });
    });
  });

  describe('create form', () => {
    function getFormInput(label: string) {
      const labels = screen.getAllByText(label);
      const formLabel = labels.find((l) => l.tagName === 'LABEL' && l.closest('form'));
      return formLabel?.querySelector('input');
    }

    function queryFormInput(label: string): HTMLElement | null {
      const labels = screen.queryAllByText(label);
      const formLabel = labels.find((l) => l.tagName === 'LABEL' && l.closest('form'));
      const input = formLabel?.querySelector('input');
      return (input as HTMLElement | null) ?? null;
    }

    it('shows a "New service" button', async () => {
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) });
      renderWithProviders(<ServicesPage />, { client });
      expect(screen.getByRole('button', { name: 'New service' })).toBeInTheDocument();
    });

    it('shows the form when the button is clicked', async () => {
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) });
      renderWithProviders(<ServicesPage />, { client });
      await userEvent.setup().click(screen.getByRole('button', { name: 'New service' }));
      expect(getFormInput('Name')).toBeInTheDocument();
      expect(getFormInput('Owner team')).toBeInTheDocument();
    });

    it('hides the form when the button is clicked again', async () => {
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) });
      renderWithProviders(<ServicesPage />, { client });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'New service' }));
      expect(getFormInput('Name')).toBeInTheDocument();
      const cancelButtons = screen.getAllByRole('button', { name: 'Cancel' });
      const cancelButton = cancelButtons[cancelButtons.length - 1];
      if (!cancelButton) throw new Error('Cancel button not found');
      await user.click(cancelButton);
      expect(queryFormInput('Name')).not.toBeInTheDocument();
    });

    it('refetches services on successful creation', async () => {
      const listServices = vi
        .fn()
        .mockResolvedValueOnce([makeService()])
        .mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })]);
      const createService = vi.fn().mockResolvedValue(makeService({ id: 2, name: 'db', owner_team: 'data' }));
      const client = makeFakeClient({ listServices, createService });
      renderWithProviders(<ServicesPage />, { client });
      await screen.findByText('api');
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'New service' }));
      const nameInput = getFormInput('Name');
      const teamInput = getFormInput('Owner team');
      if (!nameInput || !teamInput) throw new Error('inputs not found');
      await user.type(nameInput, 'db');
      await user.type(teamInput, 'data');
      await user.click(screen.getByRole('button', { name: 'Create service' }));
      await waitFor(() => {
        expect(screen.getByText('db')).toBeInTheDocument();
      });
      expect(listServices.mock.calls.length).toBeGreaterThan(1);
    });

    it('closes the form after successful creation', async () => {
      const createService = vi.fn().mockResolvedValue(makeService({ id: 2, name: 'db' }));
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([makeService()]), createService });
      renderWithProviders(<ServicesPage />, { client });
      await screen.findByText('api');
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'New service' }));
      expect(getFormInput('Name')).toBeInTheDocument();
      const nameInput = getFormInput('Name');
      const teamInput = getFormInput('Owner team');
      if (!nameInput || !teamInput) throw new Error('inputs not found');
      await user.type(nameInput, 'db');
      await user.type(teamInput, 'data');
      await user.click(screen.getByRole('button', { name: 'Create service' }));
      await waitFor(() => {
        expect(queryFormInput('Name')).not.toBeInTheDocument();
      });
    });
  });
});
