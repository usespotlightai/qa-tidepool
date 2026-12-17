import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { makeActionItem, makeFakeClient, makeService, renderWithProviders } from '../test-utils';
import { ActionItemsPage } from './ActionItemsPage';

const services = [makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })];

function setup(route = '/action-items', items = [makeActionItem()], extra = {}) {
  const listActionItems = vi.fn().mockResolvedValue(items);
  const client = makeFakeClient({ listActionItems, listServices: vi.fn().mockResolvedValue(services), ...extra });
  renderWithProviders(<ActionItemsPage />, { route, client });
  return { listActionItems };
}

describe('ActionItemsPage', () => {
  it('renders columns and links', async () => {
    setup();
    expect(await screen.findByText('Add alert')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Title', 'Owner', 'Due date', 'Status', 'Service', 'Postmortem', 'Actions',
    ]);
    expect(screen.getAllByText('ada@example.com')[1]).toBeInTheDocument();
    expect(screen.getByText('2026-12-01')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'db' })).toHaveAttribute('href', '/services/2');
    expect(screen.getByRole('link', { name: 'Postmortem' })).toHaveAttribute('href', '/incidents/7/postmortem');
  });

  it('marks overdue rows with text only on overdue items', async () => {
    setup('/action-items', [
      makeActionItem({ id: 1, title: 'Late', overdue: true }),
      makeActionItem({ id: 2, title: 'Fine' }),
    ]);
    const late = (await screen.findByText('Late')).closest('tr') as HTMLElement;
    const fine = screen.getByText('Fine').closest('tr') as HTMLElement;
    expect(within(late).getByText('Overdue')).toBeInTheDocument();
    expect(within(fine).queryByText('Overdue')).toBeNull();
  });

  it('checking overdue calls the API and updates the URL', async () => {
    const { listActionItems } = setup();
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenLastCalledWith({});
    await userEvent.setup().click(screen.getByRole('checkbox', { name: 'Overdue only' }));
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ overdue: true }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?overdue=true');
  });

  it('reads initial overdue and status from the URL', async () => {
    const { listActionItems } = setup('/action-items?overdue=true&status=open');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({ overdue: true, status: 'open' });
    expect(screen.getByRole('checkbox', { name: 'Overdue only' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('open');
  });

  it('status filter sets the query and a bad status is ignored', async () => {
    const { listActionItems } = setup('/action-items?status=bogus');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({});
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'done');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ status: 'done' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?status=done');
  });

  it('marks an open item done and refetches; done rows show Reopen instead', async () => {
    const updateActionItem = vi.fn().mockResolvedValue(makeActionItem({ status: 'done' }));
    const { listActionItems } = setup(
      '/action-items',
      [makeActionItem({ id: 1 }), makeActionItem({ id: 2, title: 'Old', status: 'done' })],
      { updateActionItem },
    );
    await screen.findByText('Add alert');
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Mark done: Old' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reopen: Add alert' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mark done: Add alert' }));
    expect(updateActionItem).toHaveBeenCalledWith(1, { status: 'done' });
    await waitFor(() => expect(listActionItems).toHaveBeenCalledTimes(2));
  });

  it('reopens a done item and refetches', async () => {
    const updateActionItem = vi.fn().mockResolvedValue(makeActionItem({ status: 'open' }));
    const { listActionItems } = setup('/action-items', [makeActionItem({ id: 2, title: 'Old', status: 'done' })], {
      updateActionItem,
    });
    await screen.findByText('Old');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reopen: Old' }));
    expect(updateActionItem).toHaveBeenCalledWith(2, { status: 'open' });
    await waitFor(() => expect(listActionItems).toHaveBeenCalledTimes(2));
  });

  it('disables Reopen while pending', async () => {
    const updateActionItem = vi.fn().mockReturnValue(new Promise(() => {}));
    setup('/action-items', [makeActionItem({ id: 2, title: 'Old', status: 'done' })], { updateActionItem });
    await screen.findByText('Old');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reopen: Old' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reopen: Old' })).toBeDisabled());
  });

  it('shows an alert when reopen fails and keeps the list', async () => {
    const updateActionItem = vi.fn().mockRejectedValue(new Error('nope'));
    const { listActionItems } = setup('/action-items', [makeActionItem({ title: 'Old', status: 'done' })], {
      updateActionItem,
    });
    await screen.findByText('Old');
    await userEvent.setup().click(screen.getByRole('button', { name: /Reopen/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
    expect(screen.getByText('Old')).toBeInTheDocument();
    expect(listActionItems).toHaveBeenCalledTimes(1);
  });

  it('shows an alert when mark done fails and keeps the list', async () => {
    const updateActionItem = vi.fn().mockRejectedValue(new Error('nope'));
    const { listActionItems } = setup('/action-items', [makeActionItem()], { updateActionItem });
    await screen.findByText('Add alert');
    await userEvent.setup().click(screen.getByRole('button', { name: /Mark done/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
    expect(screen.getByText('Add alert')).toBeInTheDocument();
    expect(listActionItems).toHaveBeenCalledTimes(1);
  });

  it('shows empty, loading and error states', async () => {
    setup('/action-items', []);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(await screen.findByText('No action items found.')).toBeInTheDocument();
  });

  it('shows an error', async () => {
    const client = makeFakeClient({ listActionItems: vi.fn().mockRejectedValue(new Error('boom')) });
    renderWithProviders(<ActionItemsPage />, { route: '/action-items', client });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('service filter sets the query and the URL', async () => {
    const { listActionItems } = setup();
    await screen.findByText('Add alert');
    await userEvent.setup().selectOptions(await screen.findByRole('combobox', { name: 'Service' }), 'db');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ service_id: 2 }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?service_id=2');
  });

  it('reads service_id with the other filters from the URL', async () => {
    const { listActionItems } = setup('/action-items?service_id=2&status=open&overdue=true');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({ overdue: true, status: 'open', service_id: 2 });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Service' })).toHaveDisplayValue('db'));
  });

  it.each(['abc', '0'])('ignores an invalid service_id %s', async (bad) => {
    const { listActionItems } = setup(`/action-items?service_id=${bad}`);
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({});
    expect(screen.getByRole('combobox', { name: 'Service' })).toHaveValue('');
  });

  it('choosing All removes service_id and keeps other params', async () => {
    const { listActionItems } = setup('/action-items?service_id=2&status=open');
    await screen.findByText('Add alert');
    await screen.findByRole('option', { name: 'db' });
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Service' }), 'All');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ status: 'open' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?status=open');
  });

  it('sends an unknown service id and shows a Service # option', async () => {
    const { listActionItems } = setup('/action-items?service_id=99');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({ service_id: 99 });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Service' })).toHaveDisplayValue('Service #99'));
  });

  it('choosing an owner calls listActionItems with the owner and sets ?owner= in the URL', async () => {
    const { listActionItems } = setup(
      '/action-items',
      [
        makeActionItem({ id: 1, title: 'Ada task', owner_email: 'ada@example.com' }),
        makeActionItem({ id: 2, title: 'Bob task', owner_email: 'bob@example.com' }),
      ],
    );
    await screen.findByText('Ada task');
    expect(listActionItems).toHaveBeenLastCalledWith({});
    await userEvent.setup().selectOptions(await screen.findByRole('combobox', { name: 'Owner' }), 'bob@example.com');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ owner: 'bob@example.com' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?owner=bob%40example.com');
  });

  it('reads initial owner from the URL together with other filters', async () => {
    const { listActionItems } = setup(
      '/action-items?owner=ada%40example.com&status=open&overdue=true',
      [makeActionItem({ id: 1, title: 'Ada task', owner_email: 'ada@example.com' })],
    );
    await screen.findByText('Ada task');
    expect(listActionItems).toHaveBeenCalledWith({ owner: 'ada@example.com', status: 'open', overdue: true });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveValue('ada@example.com'));
  });

  it('choosing All removes owner and keeps other params', async () => {
    const { listActionItems } = setup(
      '/action-items?owner=bob%40example.com&status=open',
      [
        makeActionItem({ id: 1, title: 'Ada task', owner_email: 'ada@example.com' }),
        makeActionItem({ id: 2, title: 'Bob task', owner_email: 'bob@example.com' }),
      ],
    );
    await screen.findByText('Ada task');
    await screen.findByRole('option', { name: 'bob@example.com' });
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Owner' }), 'All');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ status: 'open' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?status=open');
  });

  it('owner options come from the unfiltered list and duplicates differing only in case collapse', async () => {
    const { listActionItems } = setup(
      '/action-items',
      [
        makeActionItem({ id: 1, title: 'Task 1', owner_email: 'Ada@example.com' }),
        makeActionItem({ id: 2, title: 'Task 2', owner_email: 'ada@example.com' }),
        makeActionItem({ id: 3, title: 'Task 3', owner_email: 'bob@example.com' }),
      ],
    );
    await screen.findByText('Task 1');
    const ownerSelect = await screen.findByRole('combobox', { name: 'Owner' });
    const options = within(ownerSelect).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['All', 'Ada@example.com', 'bob@example.com']);
  });

  it('stays available after one is selected and options include stale owner', async () => {
    const { listActionItems } = setup(
      '/action-items?owner=charlie%40example.com',
      [
        makeActionItem({ id: 1, title: 'Ada task', owner_email: 'ada@example.com' }),
        makeActionItem({ id: 2, title: 'Bob task', owner_email: 'bob@example.com' }),
      ],
    );
    await screen.findByText('Ada task');
    const ownerSelect = await screen.findByRole('combobox', { name: 'Owner' });
    const options = within(ownerSelect).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['All', 'ada@example.com', 'bob@example.com', 'charlie@example.com']);
    await userEvent.setup().selectOptions(ownerSelect, 'ada@example.com');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ owner: 'ada@example.com' }));
  });

  it('sends an unknown owner and shows it as an option', async () => {
    const { listActionItems } = setup(
      '/action-items?owner=unknown%40example.com',
      [makeActionItem({ id: 1, title: 'Ada task', owner_email: 'ada@example.com' })],
    );
    await screen.findByText('Ada task');
    expect(listActionItems).toHaveBeenCalledWith({ owner: 'unknown@example.com' });
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveDisplayValue('unknown@example.com'),
    );
  });

  it('ignores a blank owner', async () => {
    const { listActionItems } = setup('/action-items?owner=%20');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({});
    expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveValue('');
  });

  it('team options come from the services, deduped exactly and sorted', async () => {
    setup('/action-items', [makeActionItem()], {
      listServices: vi.fn().mockResolvedValue([
        makeService({ id: 1, owner_team: 'data' }),
        makeService({ id: 2, owner_team: 'core' }),
        makeService({ id: 3, owner_team: 'data' }),
        makeService({ id: 4, owner_team: 'Core' }),
      ]),
    });
    const select = await screen.findByRole('combobox', { name: 'Team' });
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(4));
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['All', 'Core', 'core', 'data']);
  });

  it('choosing a team calls listActionItems with the team and sets ?team=', async () => {
    const { listActionItems } = setup();
    await screen.findByText('Add alert');
    const select = screen.getByRole('combobox', { name: 'Team' });
    await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.setup().selectOptions(select, 'data');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ team: 'data' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?team=data');
  });

  it('reads the team from the URL together with the other filters', async () => {
    const { listActionItems } = setup(
      '/action-items?team=data&overdue=true&status=open&service_id=2&owner=ada%40example.com',
    );
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({
      overdue: true, status: 'open', service_id: 2, owner: 'ada@example.com', team: 'data',
    });
  });

  it('choosing All removes team and keeps other params', async () => {
    const { listActionItems } = setup('/action-items?team=data&status=open');
    await screen.findByText('Add alert');
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Team' }), 'All');
    await waitFor(() => expect(listActionItems).toHaveBeenLastCalledWith({ status: 'open' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/action-items?status=open');
  });

  it('sends an unknown team and shows it as an option', async () => {
    const { listActionItems } = setup('/action-items?team=ghosts');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({ team: 'ghosts' });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Team' })).toHaveDisplayValue('ghosts'));
  });

  it('ignores a blank team', async () => {
    const { listActionItems } = setup('/action-items?team=%20');
    await screen.findByText('Add alert');
    expect(listActionItems).toHaveBeenCalledWith({});
    expect(screen.getByRole('combobox', { name: 'Team' })).toHaveValue('');
  });
});
