import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { makeFakeClient, makeIncident, makeService, renderWithProviders } from '../test-utils';
import { IncidentsPage } from './IncidentsPage';

const services = [makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })];

function setup(route = '/incidents', incidents = [makeIncident()]) {
  const listIncidents = vi.fn().mockResolvedValue(incidents);
  const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue(services), listIncidents });
  renderWithProviders(<IncidentsPage />, { route, client });
  return { listIncidents };
}

describe('IncidentsPage', () => {
  it('renders rows with service names, assignee and link', async () => {
    setup('/incidents', [
      makeIncident({ id: 5, title: 'DB down', service_id: 2, assignee: 'sam' }),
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

  it('shows the owner name with the email as a tooltip, after Assignee', async () => {
    setup('/incidents', [
      makeIncident({ assignee: 'sam', owner_name: 'Ada Lovelace', owner_email: 'ada@example.com' }),
    ]);
    const cell = await screen.findByRole('cell', { name: 'Ada Lovelace' });
    expect(cell).toHaveAttribute('title', 'ada@example.com');
    expect(screen.getByRole('cell', { name: 'sam' })).toBeInTheDocument();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers.indexOf('Owner')).toBe(headers.indexOf('Assignee') + 1);
  });

  it('shows a dash without a title when there is no owner', async () => {
    setup('/incidents', [makeIncident({ assignee: 'sam' })]);
    await screen.findByRole('cell', { name: 'sam' });
    const row = screen.getByRole('link').closest('tr') as HTMLElement;
    const dash = within(row).getByRole('cell', { name: '—' });
    expect(dash).not.toHaveAttribute('title');
  });

  it('reads initial filters from the URL', async () => {
    const { listIncidents } = setup('/incidents?status=resolved&severity=SEV1&service_id=2');
    await screen.findByRole('link');
    expect(listIncidents).toHaveBeenCalledWith({ status: 'resolved', severity: 'SEV1', service_id: 2 });
    expect(screen.getByLabelText('Status')).toHaveValue('resolved');
    expect(screen.getByLabelText('Severity')).toHaveValue('SEV1');
    await waitFor(() => expect(screen.getByLabelText('Service')).toHaveValue('2'));
  });

  it('ignores invalid query values', async () => {
    const { listIncidents } = setup('/incidents?status=bogus&severity=SEV9&service_id=abc');
    await screen.findByRole('link');
    expect(listIncidents).toHaveBeenCalledWith({});
    expect(screen.getByLabelText('Status')).toHaveValue('');
  });

  it.each([
    ['Status', 'acknowledged', '?status=acknowledged', { status: 'acknowledged' }],
    ['Severity', 'SEV3', '?severity=SEV3', { severity: 'SEV3' }],
    ['Service', 'db', '?service_id=2', { service_id: 2 }],
  ])('changing %s refetches and updates the URL', async (label, option, search, expected) => {
    const { listIncidents } = setup();
    await screen.findByRole('link');
    await waitFor(() => expect(screen.getByRole('option', { name: 'db' })).toBeInTheDocument());
    await userEvent.setup().selectOptions(screen.getByLabelText(label), option);
    await waitFor(() => expect(listIncidents).toHaveBeenLastCalledWith(expected));
    expect(screen.getByTestId('location')).toHaveTextContent(`/incidents${search}`);
  });

  it('selecting All removes the param', async () => {
    const { listIncidents } = setup('/incidents?status=resolved');
    await screen.findByRole('link');
    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'All');
    await waitFor(() => expect(listIncidents).toHaveBeenLastCalledWith({}));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/incidents$/);
  });

  it('shows the empty state', async () => {
    setup('/incidents', []);
    expect(await screen.findByText('No incidents found.')).toBeInTheDocument();
  });

  it('shows the error state', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue(services),
      listIncidents: vi.fn().mockRejectedValue(new Error('boom')),
    });
    renderWithProviders(<IncidentsPage />, { client });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it('still lists incidents when services fail to load', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockRejectedValue(new Error('nope')),
      listIncidents: vi.fn().mockResolvedValue([makeIncident({ service_id: 3 })]),
    });
    renderWithProviders(<IncidentsPage />, { client });
    expect(await screen.findByRole('cell', { name: 'Service #3' })).toBeInTheDocument();
  });
});
