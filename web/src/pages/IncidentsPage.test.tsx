import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentsPage } from './IncidentsPage';

const services = [makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })];

function setup(route = '/incidents', incidents = [makeIncident()]) {
  const listIncidentsPage = vi.fn().mockResolvedValue({ items: incidents, next_cursor: null });
  const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
  renderWithProviders(<IncidentsPage />, { route, client });
  return { listIncidentsPage };
}

describe('IncidentsPage', () => {
  it('renders rows with service names, responder and link', async () => {
    setup('/incidents', [
      makeIncident({ id: 5, title: 'DB down', service_id: 2, responder: 'sam' }),
      makeIncident({ id: 6, title: 'Slow', service_id: 99 }),
    ]);
    const link = await screen.findByRole('link', { name: 'DB down' });
    expect(link).toHaveAttribute('href', '/incidents/5');
    expect(screen.getByRole('link', { name: 'Slow' })).toHaveAttribute('href', '/incidents/6');
    await waitFor(() => expect(screen.getByRole('cell', { name: 'db' })).toBeInTheDocument());
    expect(screen.getByRole('cell', { name: 'sam' })).toBeInTheDocument();
    const slowRow = screen.getByRole('link', { name: 'Slow' }).closest('tr');
    expect(slowRow).not.toBeNull();
    expect(within(slowRow as HTMLElement).getAllByRole('cell', { name: '—' })).toHaveLength(2);
    expect(screen.getByRole('cell', { name: 'Service #99' })).toBeInTheDocument();
  });

  describe('total count', () => {
    function setupTotal(first: number | null) {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1 })], next_cursor: 'c1', total: first })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'Second' })], next_cursor: null, total: 7 })
        .mockResolvedValue({ items: [makeIncident({ id: 9, title: 'Filtered' })], next_cursor: null, total: 3 });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { client });
    }

    it('shows the total, and keeps it after Load more', async () => {
      setupTotal(42);
      expect(await screen.findByText('42 incidents')).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Second' });
      expect(screen.getByText('42 incidents')).toBeInTheDocument();
    });

    it('uses the singular for one', async () => {
      setupTotal(1);
      expect(await screen.findByText('1 incident')).toBeInTheDocument();
    });

    it('shows nothing when the total is unknown', async () => {
      setupTotal(null);
      await screen.findByRole('link', { name: /./ });
      expect(screen.queryByText(/\d+ incidents?$/)).not.toBeInTheDocument();
    });

    it('shows the new total when a filter changes', async () => {
      setupTotal(42);
      await screen.findByText('42 incidents');
      await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'triggered');
      expect(await screen.findByText('7 incidents')).toBeInTheDocument();
    });
  });

  it('shows the owner name with the email as a tooltip, after Responder', async () => {
    setup('/incidents', [
      makeIncident({ responder: 'sam', owner_name: 'Ada Lovelace', owner_email: 'ada@example.com' }),
    ]);
    const cell = await screen.findByRole('cell', { name: 'Ada Lovelace' });
    expect(cell).toHaveAttribute('title', 'ada@example.com');
    expect(screen.getByRole('cell', { name: 'sam' })).toBeInTheDocument();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers.indexOf('Owner')).toBe(headers.indexOf('Responder') + 1);
  });

  it('shows a dash without a title when there is no owner', async () => {
    setup('/incidents', [makeIncident({ responder: 'sam' })]);
    await screen.findByRole('cell', { name: 'sam' });
    const row = screen.getByRole('link').closest('tr') as HTMLElement;
    const dash = within(row).getByRole('cell', { name: '—' });
    expect(dash).not.toHaveAttribute('title');
  });

  it('reads initial filters from the URL', async () => {
    const { listIncidentsPage } = setup('/incidents?status=resolved&severity=SEV1&service_id=2');
    await screen.findByRole('link');
    expect(listIncidentsPage).toHaveBeenCalledWith({ status: 'resolved', severity: 'SEV1', service_id: 2 });
    expect(screen.getByLabelText('Status')).toHaveValue('resolved');
    expect(screen.getByLabelText('Severity')).toHaveValue('SEV1');
    await waitFor(() => expect(screen.getByLabelText('Service')).toHaveValue('2'));
  });

  it('ignores invalid query values', async () => {
    const { listIncidentsPage } = setup('/incidents?status=bogus&severity=SEV9&service_id=abc');
    await screen.findByRole('link');
    expect(listIncidentsPage).toHaveBeenCalledWith({});
    expect(screen.getByLabelText('Status')).toHaveValue('');
  });

  it.each([
    ['Status', 'acknowledged', '?status=acknowledged', { status: 'acknowledged' }],
    ['Severity', 'SEV3', '?severity=SEV3', { severity: 'SEV3' }],
    ['Service', 'db', '?service_id=2', { service_id: 2 }],
  ])('changing %s refetches and updates the URL', async (label, option, search, expected) => {
    const { listIncidentsPage } = setup();
    await screen.findByRole('link');
    await waitFor(() => expect(screen.getByRole('option', { name: 'db' })).toBeInTheDocument());
    await userEvent.setup().selectOptions(screen.getByLabelText(label), option);
    await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith(expected));
    expect(screen.getByTestId('location')).toHaveTextContent(`/incidents${search}`);
  });

  it('selecting All removes the param', async () => {
    const { listIncidentsPage } = setup('/incidents?status=resolved');
    await screen.findByRole('link');
    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'All');
    await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents$/);
  });

  it('hides older incidents by default and the Show older toggle sets include_old', async () => {
    const { listIncidentsPage } = setup();
    await screen.findByRole('link');
    expect(listIncidentsPage).toHaveBeenLastCalledWith({});
    const box = screen.getByRole('checkbox', { name: 'Show older' });
    expect(box).not.toBeChecked();
    await userEvent.setup().click(box);
    await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ include_old: true }));
    expect(screen.getByTestId('location')).toHaveTextContent('/incidents?include_old=true');
    expect(screen.getByRole('checkbox', { name: 'Show older' })).toBeChecked();
  });

  it('reads include_old from the URL and keeps it when loading more', async () => {
    const listIncidentsPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [makeIncident({ id: 1 })], next_cursor: 'c1' })
      .mockResolvedValue({ items: [makeIncident({ id: 2, title: 'Second' })], next_cursor: null });
    const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
    renderWithProviders(<IncidentsPage />, { route: '/incidents?include_old=true', client });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() =>
      expect(listIncidentsPage).toHaveBeenLastCalledWith({ include_old: true, cursor: 'c1' }),
    );
  });

  it('the Unassigned only toggle sets and clears unassigned in the URL', async () => {
    const { listIncidentsPage } = setup();
    await screen.findByRole('link');
    const user = userEvent.setup();
    const box = screen.getByRole('checkbox', { name: 'Unassigned only' });
    expect(box).not.toBeChecked();
    await user.click(box);
    await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ unassigned: true }));
    expect(screen.getByTestId('location')).toHaveTextContent('/incidents?unassigned=true');
    await user.click(screen.getByRole('checkbox', { name: 'Unassigned only' }));
    await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents$/);
  });

  it('reads unassigned from the URL, combines it with status and keeps it when loading more', async () => {
    const listIncidentsPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [makeIncident({ id: 1 })], next_cursor: 'c1' })
      .mockResolvedValue({ items: [makeIncident({ id: 2, title: 'Second' })], next_cursor: null });
    const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
    renderWithProviders(<IncidentsPage />, { route: '/incidents?status=triggered&unassigned=true', client });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Load more' }));
    expect(screen.getByRole('checkbox', { name: 'Unassigned only' })).toBeChecked();
    await waitFor(() =>
      expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'triggered', unassigned: true, cursor: 'c1' }),
    );
  });

  it.each(['false', '1'])('treats unassigned=%s in the URL as off', async (v) => {
    const { listIncidentsPage } = setup(`/incidents?unassigned=${v}`);
    await screen.findByRole('link');
    expect(listIncidentsPage).toHaveBeenLastCalledWith({});
    expect(screen.getByRole('checkbox', { name: 'Unassigned only' })).not.toBeChecked();
  });

  describe('responder filter', () => {
    it('lists All plus distinct responders, case-insensitively and without nulls', async () => {
      setup('/incidents', [
        makeIncident({ id: 1, responder: 'sam' }),
        makeIncident({ id: 2, responder: 'Sam' }),
        makeIncident({ id: 3, responder: 'alex' }),
        makeIncident({ id: 4, responder: null }),
      ]);
      await screen.findAllByRole('link');
      const options = within(screen.getByLabelText('Responder')).getAllByRole('option');
      expect(options.map((o) => o.textContent)).toEqual(['All', 'alex', 'sam']);
    });

    it('selecting a responder refetches with responder and updates the URL', async () => {
      const { listIncidentsPage } = setup('/incidents', [makeIncident({ responder: 'sam' })]);
      await screen.findByRole('link');
      await userEvent.setup().selectOptions(screen.getByLabelText('Responder'), 'sam');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ responder: 'sam' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?responder=sam');
    });

    it('reads responder from the URL, selects it and combines it with other filters', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered&responder=sam', [makeIncident({ responder: 'sam' })]);
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({ status: 'triggered', responder: 'sam' });
      expect(screen.getByLabelText('Responder')).toHaveValue('sam');
    });

    it('keeps an unknown responder from the URL as a selected option', async () => {
      setup('/incidents?responder=zed', [makeIncident({ responder: 'sam' })]);
      await screen.findByRole('link');
      expect(screen.getByLabelText('Responder')).toHaveValue('zed');
    });

    it('choosing a responder clears unassigned, and ticking Unassigned only clears responder', async () => {
      const { listIncidentsPage } = setup('/incidents?unassigned=true', [makeIncident({ responder: 'sam' })]);
      await screen.findByRole('link');
      const user = userEvent.setup();
      await user.selectOptions(screen.getByLabelText('Responder'), 'sam');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ responder: 'sam' }));
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents\?responder=sam$/);
      await user.click(screen.getByLabelText('Unassigned only'));
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ unassigned: true }));
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents\?unassigned=true$/);
    });

    it('sends only responder when the URL has both', async () => {
      const { listIncidentsPage } = setup('/incidents?responder=sam&unassigned=true', [makeIncident({ responder: 'sam' })]);
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({ responder: 'sam' });
      expect(listIncidentsPage).not.toHaveBeenCalledWith(expect.objectContaining({ unassigned: true }));
      expect(screen.getByLabelText('Unassigned only')).not.toBeChecked();
    });
  });

  describe('owner filter', () => {
    const ada = { owner_name: 'Ada Lovelace', owner_email: 'ada@example.com' };
    const bob = { owner_name: 'Bob Ray', owner_email: 'bob@example.com' };

    it('lists All plus distinct owners as name/email options', async () => {
      setup('/incidents', [
        makeIncident({ id: 1, ...bob }),
        makeIncident({ id: 2, ...ada }),
        makeIncident({ id: 3, ...ada }),
        makeIncident({ id: 4 }),
      ]);
      await screen.findAllByRole('link');
      const options = within(screen.getByLabelText('Owner')).getAllByRole('option');
      expect(options.map((o) => o.textContent)).toEqual(['All', 'Ada Lovelace', 'Bob Ray']);
      expect(options.map((o) => (o as HTMLOptionElement).value)).toEqual(['', 'ada@example.com', 'bob@example.com']);
    });

    it('selecting an owner refetches with owner and updates the URL', async () => {
      const { listIncidentsPage } = setup('/incidents', [makeIncident(ada)]);
      await screen.findByRole('link');
      await userEvent.setup().selectOptions(screen.getByLabelText('Owner'), 'Ada Lovelace');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith(expect.objectContaining({ owner: 'ada@example.com' })));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?owner=ada%40example.com');
    });

    it('reads the owner from the URL on load and shows it selected', async () => {
      const { listIncidentsPage } = setup('/incidents?owner=ada@example.com', [makeIncident(ada)]);
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({ owner: 'ada@example.com' });
      expect(screen.getByLabelText('Owner')).toHaveValue('ada@example.com');
    });

    it('selecting All removes the param', async () => {
      const { listIncidentsPage } = setup('/incidents?owner=ada@example.com', [makeIncident(ada)]);
      await screen.findByRole('link');
      await userEvent.setup().selectOptions(screen.getByLabelText('Owner'), 'All');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents$/);
    });

    it('combines with other filters', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered&owner=ada@example.com', [makeIncident(ada)]);
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({ status: 'triggered', owner: 'ada@example.com' });
      await userEvent.setup().selectOptions(screen.getByLabelText('Severity'), 'SEV3');
      await waitFor(() =>
        expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'triggered', severity: 'SEV3', owner: 'ada@example.com' }),
      );
    });

    it('selecting an owner keeps other filters in the URL', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered', [makeIncident(ada)]);
      await screen.findByRole('link');
      await userEvent.setup().selectOptions(screen.getByLabelText('Owner'), 'Ada Lovelace');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'triggered', owner: 'ada@example.com' }));
    });

    it('treats a blank param as no filter', async () => {
      const { listIncidentsPage } = setup('/incidents?owner=%20', [makeIncident()]);
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({});
      expect(screen.getByLabelText('Owner')).toHaveValue('');
    });

    it('keeps the selected owner as an option when the list is empty', async () => {
      setup('/incidents?owner=ghost@example.com', []);
      await screen.findByText('No incidents found.');
      expect(screen.getByLabelText('Owner')).toHaveValue('ghost@example.com');
      expect(screen.getByRole('option', { name: 'ghost@example.com' })).toBeInTheDocument();
    });
  });

  it('shows the empty state', async () => {
    setup('/incidents', []);
    expect(await screen.findByText('No incidents found.')).toBeInTheDocument();
  });

  it('shows the error state', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue(services),
      listIncidentsPage: vi.fn().mockRejectedValue(new Error('boom')),
    });
    renderWithProviders(<IncidentsPage />, { client });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('still lists incidents when services fail to load', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockRejectedValue(new Error('nope')),
      listIncidentsPage: vi.fn().mockResolvedValue({ items: [makeIncident({ service_id: 3 })], next_cursor: null }),
    });
    renderWithProviders(<IncidentsPage />, { client });
    expect(await screen.findByRole('cell', { name: 'Service #3' })).toBeInTheDocument();
  });

  describe('tag filter', () => {
    it('shows tag chips per row', async () => {
      setup('/incidents', [makeIncident({ tags: ['db', 'prod'] })]);
      const list = await screen.findByRole('list', { name: 'Tags' });
      expect(within(list).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['db', 'prod']);
    });

    it('lists distinct tags as options and filters via the URL and API', async () => {
      const { listIncidentsPage } = setup('/incidents', [makeIncident({ tags: ['prod', 'db'] }), makeIncident({ id: 2, tags: ['db'] })]);
      await screen.findAllByRole('link');
      const select = screen.getByLabelText('Tag');
      expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['All', 'db', 'prod']);
      await userEvent.selectOptions(select, 'db');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ tag: ['db'] }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?tag=db');
    });

    it('reads the tag from the URL and keeps it when no incident carries it', async () => {
      const { listIncidentsPage } = setup('/incidents?tag=%20gone%20', []);
      await waitFor(() => expect(listIncidentsPage).toHaveBeenCalledWith({ tag: ['gone'] }));
      expect(screen.getByLabelText('Tag')).toHaveValue('gone');
    });

    it('treats a blank tag param as unset', async () => {
      const { listIncidentsPage } = setup('/incidents?tag=%20');
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({});
    });
  });

  describe('sort order', () => {
    function setupPages(route: string) {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1, title: 'Oldest' })], next_cursor: 'c1' })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'Next oldest' })], next_cursor: null })
        .mockResolvedValue({ items: [makeIncident({ id: 9, title: 'Newest' })], next_cursor: null });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { route, client });
      return { listIncidentsPage };
    }

    it('defaults to newest first without an order param', async () => {
      const { listIncidentsPage } = setup();
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenLastCalledWith({});
      expect(screen.getByLabelText('Sort')).toHaveValue('');
      expect(screen.getByRole('option', { name: 'Newest first' })).toHaveProperty('selected', true);
    });

    it('choosing Oldest first sets order=asc and refetches ascending', async () => {
      const { listIncidentsPage } = setup();
      await screen.findByRole('link');
      await userEvent.setup().selectOptions(screen.getByLabelText('Sort'), 'Oldest first');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ order: 'asc' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?order=asc');
    });

    it('choosing Newest first removes the param', async () => {
      const { listIncidentsPage } = setup('/incidents?order=asc');
      await screen.findByRole('link');
      await userEvent.setup().selectOptions(screen.getByLabelText('Sort'), 'Newest first');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents$/);
    });

    it('reads order=asc from the URL and shows Oldest first', async () => {
      const { listIncidentsPage } = setup('/incidents?order=asc');
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({ order: 'asc' });
      expect(screen.getByLabelText('Sort')).toHaveValue('asc');
    });

    it.each(['sideways', 'desc', 'ASC', ''])('treats order=%s in the URL as newest first', async (v) => {
      const { listIncidentsPage } = setup(`/incidents?order=${v}`);
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenLastCalledWith({});
      expect(screen.getByLabelText('Sort')).toHaveValue('');
    });

    it('changing the order keeps other filters, and changing a filter keeps the order', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered');
      await screen.findByRole('link');
      const user = userEvent.setup();
      await user.selectOptions(screen.getByLabelText('Sort'), 'Oldest first');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'triggered', order: 'asc' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?status=triggered&order=asc');
      await user.selectOptions(screen.getByLabelText('Status'), 'resolved');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'resolved', order: 'asc' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?status=resolved&order=asc');
      expect(screen.getByLabelText('Sort')).toHaveValue('asc');
    });

    it('keeps order=asc with the cursor when loading more', async () => {
      const { listIncidentsPage } = setupPages('/incidents?order=asc');
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Next oldest' });
      expect(listIncidentsPage).toHaveBeenLastCalledWith({ order: 'asc', cursor: 'c1' });
    });

    it('drops loaded pages when the order changes', async () => {
      const { listIncidentsPage } = setupPages('/incidents?order=asc');
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Next oldest' });
      await user.selectOptions(screen.getByLabelText('Sort'), 'Newest first');
      await screen.findByRole('link', { name: 'Newest' });
      expect(listIncidentsPage).toHaveBeenLastCalledWith({});
      expect(screen.queryByRole('link', { name: 'Oldest' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Next oldest' })).not.toBeInTheDocument();
    });
  });

  describe('clear filters', () => {
    it('the button is absent with no params', async () => {
      setup('/incidents');
      await screen.findByRole('link');
      expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    });

    it('the button is absent with only order=asc', async () => {
      setup('/incidents?order=asc');
      await screen.findByRole('link');
      expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    });

    it('the button is absent with only invalid or blank values', async () => {
      setup('/incidents?status=bogus&owner=%20');
      await screen.findByRole('link');
      expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    });

    it.each([
      ['status=triggered', { status: 'triggered' }],
      ['severity=SEV1', { severity: 'SEV1' }],
      ['service_id=2', { service_id: 2 }],
      ['owner=ada%40example.com', { owner: 'ada@example.com' }],
      ['tag=prod', { tag: ['prod'] }],
      ['include_old=true', { include_old: true }],
      ['unassigned=true', { unassigned: true }],
    ])('the button shows when %s is set', async (param, expectedFilters) => {
      const { listIncidentsPage } = setup(`/incidents?${param}`);
      await screen.findByRole('link');
      expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
      expect(listIncidentsPage).toHaveBeenCalledWith(expectedFilters);
    });

    it('clicking it with several filters set clears the URL params and refetches', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered&severity=SEV1&owner=ada%40example.com');
      await screen.findByRole('link');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }));
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents$/);
    });

    it('clicking it keeps order=asc', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered&order=asc');
      await screen.findByRole('link');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }));
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ order: 'asc' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?order=asc');
    });

    it('the button disappears after the click', async () => {
      setup('/incidents?status=triggered');
      await screen.findByRole('link');
      expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument());
    });

    it('after Load more, clicking it refetches page 1 and does not reuse the cursor', async () => {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1 })], next_cursor: 'c1' })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'Second' })], next_cursor: null })
        .mockResolvedValue({ items: [makeIncident({ id: 9, title: 'Filtered' })], next_cursor: null });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { route: '/incidents?status=triggered', client });
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Second' });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }));
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
      expect(screen.queryByRole('link', { name: 'Second' })).not.toBeInTheDocument();
    });
  });

  describe('paging', () => {
    function setupPages() {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'Newer' })], next_cursor: 'c1' })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1, title: 'Older' })], next_cursor: null })
        .mockResolvedValue({ items: [makeIncident({ id: 9, title: 'Filtered' })], next_cursor: null });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { route: '/incidents?status=triggered', client });
      return { listIncidentsPage };
    }

    it('appends the next page on Load more and hides the button at the end', async () => {
      const { listIncidentsPage } = setupPages();
      await screen.findByRole('link', { name: 'Newer' });
      await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Older' });
      expect(screen.getByRole('link', { name: 'Newer' })).toBeInTheDocument();
      expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'triggered', cursor: 'c1' });
      expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    });

    it('drops loaded pages when a filter changes', async () => {
      setupPages();
      await screen.findByRole('link', { name: 'Newer' });
      await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Older' });
      await userEvent.selectOptions(screen.getByLabelText('Severity'), 'SEV1');
      await screen.findByRole('link', { name: 'Filtered' });
      expect(screen.queryByRole('link', { name: 'Older' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Newer' })).not.toBeInTheDocument();
    });
  });

  describe('New incident form', () => {
    function setupForm(createIncident = vi.fn().mockResolvedValue({ ...makeIncident({ id: 42 }), severity_capped_from: null })) {
      const listServices = vi.fn().mockResolvedValue([...services, makeService({ id: 3, name: 'legacy', archived_at: '2026-11-01T00:00:00.000Z' })]);
      const listIncidentsPage = vi.fn().mockResolvedValue({ items: [makeIncident()], next_cursor: null });
      const client = makeFakeClient({ listServices, listIncidentsPage, createIncident });
      const queryClient = makeTestQueryClient();
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      renderWithProviders(<IncidentsPage />, { route: '/incidents?status=triggered', client, queryClient });
      return { createIncident, invalidate };
    }

    async function openForm() {
      await screen.findByRole('link', { name: 'Something broke' });
      const toggle = screen.getByRole('button', { name: 'New incident' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const form = screen.getByRole('form', { name: 'New incident' });
      // The page's service query may still be settling when the form opens.
      await waitFor(() => expect(within(form).getByRole('option', { name: 'api' })).toBeInTheDocument());
      return form;
    }

    it('is hidden until the button is pressed, and offers only active services', async () => {
      setupForm();
      await screen.findByRole('link', { name: 'Something broke' });
      expect(screen.queryByRole('form', { name: 'New incident' })).not.toBeInTheDocument();
      const form = await openForm();
      const options = within(within(form).getByLabelText('Service')).getAllByRole('option').map((o) => o.textContent);
      expect(options).toEqual(['Select a service', 'api', 'db']);
      expect(within(form).getByLabelText('Severity')).toHaveValue('SEV3');
      expect(within(form).getByLabelText('Title')).toHaveAttribute('maxLength', '200');
    });

    it('shows how many title characters are left, and describes the title with the count', async () => {
      setupForm();
      const form = await openForm();
      const input = within(form).getByLabelText('Title');
      expect(within(form).getByText('200 characters remaining')).toHaveAttribute('id', 'new-incident-title-count');
      expect(input).toHaveAttribute('aria-describedby', 'new-incident-title-count');
      await userEvent.type(input, 'abc');
      expect(within(form).getByText('197 characters remaining')).toBeInTheDocument();
    });

    it('shows field errors and does not call the API when service or title is missing', async () => {
      const { createIncident } = setupForm();
      const form = await openForm();
      await userEvent.type(within(form).getByLabelText('Title'), '   ');
      await userEvent.click(within(form).getByRole('button', { name: 'Create incident' }));
      expect(within(form).getByText('Choose a service')).toHaveAttribute('role', 'alert');
      expect(within(form).getByText('Enter a title')).toBeInTheDocument();
      expect(within(form).getByLabelText('Service')).toHaveAttribute('aria-invalid', 'true');
      expect(within(form).getByLabelText('Title')).toHaveAttribute('aria-describedby', 'new-incident-title-error new-incident-title-count');
      expect(createIncident).not.toHaveBeenCalled();
    });

    it('creates the incident with a trimmed title, refreshes lists and opens the new incident', async () => {
      const { createIncident, invalidate } = setupForm();
      const form = await openForm();
      await userEvent.selectOptions(within(form).getByLabelText('Service'), 'db');
      await userEvent.type(within(form).getByLabelText('Title'), '  DB down  ');
      await userEvent.selectOptions(within(form).getByLabelText('Severity'), 'SEV1');
      await userEvent.click(within(form).getByRole('button', { name: 'Create incident' }));
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/incidents/42'));
      expect(createIncident).toHaveBeenCalledWith({ service_id: 2, title: 'DB down', severity: 'SEV1' });
      const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
      expect(keys).toEqual(expect.arrayContaining([['incidents', 'list'], ['services'], ['slo']]));
    });

    it('shows an API issue on its field and keeps the values', async () => {
      const createIncident = vi.fn().mockRejectedValue(new ApiError(400, 'invalid request: service 2 not found', [{ path: ['service_id'], message: 'service 2 not found' }]));
      setupForm(createIncident);
      const form = await openForm();
      await userEvent.selectOptions(within(form).getByLabelText('Service'), 'db');
      await userEvent.type(within(form).getByLabelText('Title'), 'DB down');
      await userEvent.click(within(form).getByRole('button', { name: 'Create incident' }));
      expect(await within(form).findByText('service 2 not found')).toHaveAttribute('id', 'new-incident-service_id-error');
      expect(within(form).getByLabelText('Service')).toHaveValue('2');
      expect(within(form).getByLabelText('Title')).toHaveValue('DB down');
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?status=triggered');
    });

    it('shows a 409 as a form error and keeps the form open', async () => {
      const createIncident = vi.fn().mockRejectedValue(new ApiError(409, 'service 2 is archived'));
      setupForm(createIncident);
      const form = await openForm();
      await userEvent.selectOptions(within(form).getByLabelText('Service'), 'db');
      await userEvent.type(within(form).getByLabelText('Title'), 'DB down');
      await userEvent.click(within(form).getByRole('button', { name: 'Create incident' }));
      expect(await within(form).findByRole('alert')).toHaveTextContent('service 2 is archived');
      expect(screen.getByRole('form', { name: 'New incident' })).toBeInTheDocument();
      expect(within(form).getByLabelText('Title')).toHaveValue('DB down');
    });

    it('disables the submit button while the request is pending', async () => {
      let resolve: (value: unknown) => void = () => {};
      const createIncident = vi.fn(() => new Promise((r) => { resolve = r; }));
      setupForm(createIncident as never);
      const form = await openForm();
      await userEvent.selectOptions(within(form).getByLabelText('Service'), 'api');
      await userEvent.type(within(form).getByLabelText('Title'), 'Down');
      await userEvent.click(within(form).getByRole('button', { name: 'Create incident' }));
      expect(await within(form).findByRole('button', { name: 'Creating…' })).toBeDisabled();
      await userEvent.click(within(form).getByRole('button', { name: 'Creating…' }));
      expect(createIncident).toHaveBeenCalledTimes(1);
      resolve({ ...makeIncident({ id: 7 }), severity_capped_from: null });
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/incidents/7'));
    });
  });

  describe('created date range', () => {
    const range = { created_after: '2026-12-01T00:00:00.000Z', created_before: '2026-12-07T23:59:59.999Z' };

    it('reads from and to from the URL, sends the UTC day bounds and shows the dates', async () => {
      const { listIncidentsPage } = setup('/incidents?from=2026-12-01&to=2026-12-07');
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith(range);
      expect(screen.getByLabelText('From')).toHaveValue('2026-12-01');
      expect(screen.getByLabelText('To')).toHaveValue('2026-12-07');
    });

    it('typing a date sets the URL and clearing it removes the param', async () => {
      const { listIncidentsPage } = setup();
      await screen.findByRole('link');
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('From'), '2026-12-01');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ created_after: range.created_after }));
      expect(screen.getByTestId('location')).toHaveTextContent('/incidents?from=2026-12-01');
      await user.clear(screen.getByLabelText('From'));
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
      expect(screen.getByTestId('location')).not.toHaveTextContent('from=');
    });

    it('shows a message and sends no request when From is after To, then requests once fixed', async () => {
      const { listIncidentsPage } = setup('/incidents?from=2026-12-08&to=2026-12-07');
      expect(await screen.findByRole('alert')).toHaveTextContent('From must not be after To.');
      expect(listIncidentsPage).not.toHaveBeenCalled();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-09' } });
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({
        created_after: '2026-12-08T00:00:00.000Z',
        created_before: '2026-12-09T23:59:59.999Z',
      });
    });

    it('requests when From equals To', async () => {
      const { listIncidentsPage } = setup('/incidents?from=2026-12-07&to=2026-12-07');
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({
        created_after: '2026-12-07T00:00:00.000Z',
        created_before: '2026-12-07T23:59:59.999Z',
      });
    });

    it('ignores malformed and impossible dates', async () => {
      const { listIncidentsPage } = setup('/incidents?from=abc&to=2026-02-30');
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({});
      expect(screen.getByLabelText('From')).toHaveValue('');
      expect(screen.getByLabelText('To')).toHaveValue('');
    });

    it('combines with other filters and persists when one changes', async () => {
      const { listIncidentsPage } = setup('/incidents?status=triggered&from=2026-12-01&to=2026-12-07');
      await screen.findByRole('link');
      expect(listIncidentsPage).toHaveBeenCalledWith({ status: 'triggered', ...range });
      await userEvent.setup().selectOptions(screen.getByLabelText('Severity'), 'SEV1');
      await waitFor(() =>
        expect(listIncidentsPage).toHaveBeenLastCalledWith({ status: 'triggered', severity: 'SEV1', ...range }),
      );
      expect(screen.getByTestId('location')).toHaveTextContent('from=2026-12-01');
    });
  });

  describe('polling', () => {
    it('advances 30s to refetch with the same filters and shows a new first-page row', async () => {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1, title: 'First' })], next_cursor: null })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'New' }), makeIncident({ id: 1, title: 'First' })], next_cursor: null });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { client });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await screen.findByRole('link', { name: 'First' });
        expect(listIncidentsPage).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(30_000);
        await screen.findByRole('link', { name: 'New' });
        expect(listIncidentsPage).toHaveBeenLastCalledWith({});
        expect(listIncidentsPage).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('after Load more, refetch updates page 1 and keeps appended rows, deduplicating by id', async () => {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'Page 1' })], next_cursor: 'c1' })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1, title: 'Page 2' })], next_cursor: 'c2' })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 3, title: 'New' }), makeIncident({ id: 2, title: 'Page 1 updated' })], next_cursor: 'c1' });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { client });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await screen.findByRole('link', { name: 'Page 1' });
        await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
        await screen.findByRole('link', { name: 'Page 2' });
        expect(screen.getByRole('link', { name: 'Page 1' })).toBeInTheDocument();
        vi.advanceTimersByTime(30_000);
        await waitFor(() => expect(listIncidentsPage).toHaveBeenCalledTimes(3));
        // After refetch: page 1 with new rows and the old page 2 row, deduplicated by id
        expect(screen.getByRole('link', { name: 'New' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Page 1 updated' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Page 2' })).toBeInTheDocument();
        // Load more button uses the appended page's cursor
        expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a rejected refetch keeps the list and shows no error alert', async () => {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1, title: 'Existing' })], next_cursor: null })
        .mockRejectedValueOnce(new Error('network error'));
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { client });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await screen.findByRole('link', { name: 'Existing' });
        vi.advanceTimersByTime(30_000);
        // Data still visible
        expect(screen.getByRole('link', { name: 'Existing' })).toBeInTheDocument();
        // No error alert (Load more error alert is different)
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a filter change still clears the appended pages', async () => {
      const listIncidentsPage = vi
        .fn()
        .mockResolvedValueOnce({ items: [makeIncident({ id: 1 })], next_cursor: 'c1' })
        .mockResolvedValueOnce({ items: [makeIncident({ id: 2, title: 'Page 2' })], next_cursor: null })
        .mockResolvedValue({ items: [makeIncident({ id: 9, title: 'Filtered' })], next_cursor: null });
      const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidentsPage });
      renderWithProviders(<IncidentsPage />, { client });
      await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Page 2' });
      await userEvent.selectOptions(screen.getByLabelText('Status'), 'triggered');
      await screen.findByRole('link', { name: 'Filtered' });
      expect(screen.queryByRole('link', { name: 'Page 2' })).not.toBeInTheDocument();
    });
  });

  describe('title search', () => {
    const boxName = { name: 'Search incident titles' };

    it('queries by title only after typing settles, and clearing drops q', async () => {
      const { listIncidentsPage } = setup();
      await screen.findByRole('link', { name: 'Something broke' });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        const box = screen.getByRole('searchbox', boxName);
        await user.type(box, 'pay');
        expect(listIncidentsPage).toHaveBeenCalledTimes(1);
        await act(async () => void vi.advanceTimersByTime(300));
        expect(listIncidentsPage).toHaveBeenLastCalledWith({ q: 'pay' });
        await user.clear(box);
        await act(async () => void vi.advanceTimersByTime(300));
        expect(listIncidentsPage).toHaveBeenLastCalledWith({});
      } finally {
        vi.useRealTimers();
      }
    });

    it('pre-fills from ?q= and keeps it when another filter changes', async () => {
      const { listIncidentsPage } = setup('/incidents?q=pay');
      expect(screen.getByRole('searchbox', boxName)).toHaveValue('pay');
      await screen.findByRole('link', { name: 'Something broke' });
      expect(listIncidentsPage).toHaveBeenLastCalledWith({ q: 'pay' });
      await userEvent.selectOptions(screen.getByLabelText('Status'), 'triggered');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({ q: 'pay', status: 'triggered' }));
      expect(screen.getByRole('searchbox', boxName)).toHaveValue('pay');
    });

    it('Clear filters empties the box and the request', async () => {
      const { listIncidentsPage } = setup('/incidents?q=pay');
      await userEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
      expect(screen.getByRole('searchbox', boxName)).toHaveValue('');
      await waitFor(() => expect(listIncidentsPage).toHaveBeenLastCalledWith({}));
      await new Promise((r) => setTimeout(r, 400));
      expect(screen.getByRole('searchbox', boxName)).toHaveValue('');
      expect(listIncidentsPage).toHaveBeenLastCalledWith({});
    });

    it('says when nothing matches the term', async () => {
      setup('/incidents?q=zzz', []);
      expect(await screen.findByText('No incidents match "zzz".')).toBeInTheDocument();
    });

    it('does not send a blank or over-long term', async () => {
      const { listIncidentsPage } = setup(`/incidents?q=${'a'.repeat(201)}`);
      await screen.findByRole('link', { name: 'Something broke' });
      expect(listIncidentsPage).toHaveBeenLastCalledWith({});
    });

    it('does not send a whitespace-only term', async () => {
      const { listIncidentsPage } = setup('/incidents?q=%20%20');
      await screen.findByRole('link', { name: 'Something broke' });
      expect(listIncidentsPage).toHaveBeenLastCalledWith({});
    });
  });
});
