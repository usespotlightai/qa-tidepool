import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeClient, makeResponseTimes, makeService, makeVolume, renderWithProviders } from '../test-utils';
import { ReportsPage } from './ReportsPage';

const DEFAULT_FROM = '2026-10-31T00:00:00.000Z';
const DEFAULT_TO = '2026-11-30T23:59:59.999Z';

function setup(overrides: Parameters<typeof makeFakeClient>[0] = {}) {
  const client = makeFakeClient({
    listServices: vi.fn().mockResolvedValue([
      makeService({ owner_team: 'platform' }),
      makeService({ id: 2, name: 'etl', owner_team: 'data' }),
      makeService({ id: 3, name: 'web', owner_team: 'platform' }),
    ]),
    getResponseTimes: vi.fn().mockResolvedValue(makeResponseTimes()),
    getVolume: vi.fn().mockResolvedValue(makeVolume()),
    ...overrides,
  });
  renderWithProviders(<ReportsPage />, { client });
  return client;
}

const csv = () => screen.getByRole('link', { name: 'Download CSV' });
const setDates = (from: string, to: string) => {
  fireEvent.change(screen.getByLabelText('From'), { target: { value: from } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: to } });
};

describe('ReportsPage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T15:00:00.000Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('renders rows with formatted durations and n/a', async () => {
    const client = setup();
    const row = (await screen.findByRole('cell', { name: 'api' })).closest('tr') as HTMLElement;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['api', 'platform', '4', '12m 30s', '1h 5m', '1h', 'n/a']);
    const teamRow = within(screen.getByRole('table', { name: 'Teams' })).getAllByRole('row')[1] as HTMLElement;
    expect(within(teamRow).getAllByRole('cell').map((c) => c.textContent)).toEqual(['platform', '4', '1m 30s', '2m', 'n/a', 'n/a']);
    expect(screen.getByText('Maintenance time is excluded from MTTA and MTTR.')).toBeInTheDocument();
    expect(client.getResponseTimes).toHaveBeenCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: '' });
    expect(client.getVolume).toHaveBeenCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: '' });
    expect(screen.getByTestId('week-2026-11-02')).toBeInTheDocument();
  });

  it('builds the team select from distinct owner teams and refetches on change', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    const select = screen.getByLabelText('Team');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['All teams', 'data', 'platform']);
    fireEvent.change(select, { target: { value: 'data' } });
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenCalledTimes(2));
    expect(client.getResponseTimes).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: 'data' });
    expect(client.getVolume).toHaveBeenCalledTimes(2);
    const url = new URL(csv().getAttribute('href') ?? '', 'http://x');
    expect(url.searchParams.get('team')).toBe('data');
  });

  it('sends include_loadtest=true on both reports and the CSV link only while ticked', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    const box = screen.getByLabelText('Include load-test services');
    expect(box).not.toBeChecked();
    expect(new URL(csv().getAttribute('href') ?? '', 'http://x').searchParams.has('include_loadtest')).toBe(false);
    fireEvent.click(box);
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenCalledTimes(2));
    const want = { from: DEFAULT_FROM, to: DEFAULT_TO, team: '', include_loadtest: 'true' };
    expect(client.getResponseTimes).toHaveBeenLastCalledWith(want);
    expect(client.getVolume).toHaveBeenLastCalledWith(want);
    expect(new URL(csv().getAttribute('href') ?? '', 'http://x').searchParams.get('include_loadtest')).toBe('true');
    fireEvent.click(box);
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenCalledTimes(3));
    expect(client.getResponseTimes).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: '' });
    expect(new URL(csv().getAttribute('href') ?? '', 'http://x').searchParams.has('include_loadtest')).toBe(false);
  });

  it('limits only the CSV link to the ticked severities', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    const sevs = () => new URL(csv().getAttribute('href') ?? '', 'http://x').searchParams.getAll('severity');
    expect(sevs()).toEqual([]);
    fireEvent.click(screen.getByLabelText('SEV2'));
    fireEvent.click(screen.getByLabelText('SEV1'));
    expect(sevs()).toEqual(['SEV1', 'SEV2']);
    fireEvent.click(screen.getByLabelText('SEV2'));
    expect(sevs()).toEqual(['SEV1']);
    expect(client.getResponseTimes).toHaveBeenCalledTimes(1);
    expect(client.getVolume).toHaveBeenCalledTimes(1);
    setDates('2026-11-30', '2026-11-01');
    expect(csv()).not.toHaveAttribute('href');
    expect(screen.getByLabelText('SEV1')).toBeChecked();
    setDates('2026-11-01', '2026-11-30');
    expect(sevs()).toEqual(['SEV1']);
  });

  it('lists services in the service select and refetches with service_id on change', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    const select = screen.getByLabelText('Service');
    const options = within(select).getAllByRole('option') as HTMLOptionElement[];
    expect(options.map((o) => [o.value, o.textContent])).toEqual([
      ['', 'All services'],
      ['1', 'api'],
      ['2', 'etl'],
      ['3', 'web'],
    ]);
    fireEvent.change(select, { target: { value: '3' } });
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenCalledTimes(2));
    expect(client.getResponseTimes).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: '', service_id: '3' });
    expect(client.getVolume).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: '', service_id: '3' });
    const url = new URL(csv().getAttribute('href') ?? '', 'http://x');
    expect(url.searchParams.get('service_id')).toBe('3');
  });

  it('sends team and service together and drops service_id for All services', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    fireEvent.change(screen.getByLabelText('Service'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Team'), { target: { value: 'platform' } });
    await vi.waitFor(() =>
      expect(client.getResponseTimes).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: 'platform', service_id: '1' }),
    );
    expect(client.getVolume).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: 'platform', service_id: '1' });
    let url = new URL(csv().getAttribute('href') ?? '', 'http://x');
    expect(url.searchParams.get('team')).toBe('platform');
    expect(url.searchParams.get('service_id')).toBe('1');

    fireEvent.change(screen.getByLabelText('Service'), { target: { value: '' } });
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: 'platform' }));
    expect(client.getVolume).toHaveBeenLastCalledWith({ from: DEFAULT_FROM, to: DEFAULT_TO, team: 'platform' });
    url = new URL(csv().getAttribute('href') ?? '', 'http://x');
    expect(url.searchParams.has('service_id')).toBe(false);
  });

  it('updates the CSV link with the range', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    expect(csv()).toHaveAttribute('download');
    expect(csv()).toHaveAttribute(
      'href',
      `/api/reports/incidents.csv?from=${encodeURIComponent(DEFAULT_FROM)}&to=${encodeURIComponent(DEFAULT_TO)}`,
    );
    setDates('2026-11-02', '2026-11-08');
    expect(csv()).toHaveAttribute(
      'href',
      `/api/reports/incidents.csv?from=${encodeURIComponent('2026-11-02T00:00:00.000Z')}&to=${encodeURIComponent('2026-11-08T23:59:59.999Z')}`,
    );
    await vi.waitFor(() => expect(client.getVolume).toHaveBeenLastCalledWith({ from: '2026-11-02T00:00:00.000Z', to: '2026-11-08T23:59:59.999Z', team: '' }));
  });

  it('shows an error', async () => {
    setup({ getResponseTimes: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByText('boom')).toHaveAttribute('role', 'alert');
  });

  it('shows the empty state', async () => {
    setup({
      getResponseTimes: vi.fn().mockResolvedValue(makeResponseTimes({ services: [], teams: [] })),
      getVolume: vi.fn().mockResolvedValue(makeVolume({ weeks: [{ week_start: '2026-11-02', total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } }] })),
    });
    expect(await screen.findByText('No incidents in this range.')).toBeInTheDocument();
  });

  it('does not fetch and disables CSV when from is after to', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-01' } });
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-10' } });
    expect(screen.getByRole('alert')).toHaveTextContent('at most 366 days');
    expect(screen.getByRole('link', { name: 'Download CSV' })).not.toHaveAttribute('href');
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('aria-disabled', 'true');
    expect(client.getResponseTimes).toHaveBeenCalledTimes(2);
  });

  it('accepts exactly 366 days and rejects 367', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    setDates('2025-11-30', '2026-11-30'); // 366 days inclusive
    expect(csv()).toHaveAttribute('href');
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenCalledTimes(2));
    setDates('2025-11-29', '2026-11-30'); // 367
    expect(screen.getByRole('link', { name: 'Download CSV' })).not.toHaveAttribute('href');
    expect(client.getResponseTimes).toHaveBeenCalledTimes(2);
  });

  it('still renders when services fail to load', async () => {
    setup({ listServices: vi.fn().mockRejectedValue(new Error('x')) });
    await screen.findByRole('cell', { name: 'api' });
    expect(within(screen.getByLabelText('Team')).getAllByRole('option')).toHaveLength(1);
    expect(within(screen.getByLabelText('Service')).getAllByRole('option').map((o) => o.textContent)).toEqual(['All services']);
  });

  it.each([
    ['Last 7 days', '2026-11-24'],
    ['Last 30 days', '2026-11-01'],
    ['Last 90 days', '2026-09-02'],
  ])('%s sets From and To to UTC days ending today, both included', async (name, from) => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getByLabelText('From')).toHaveValue(from);
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-30');
    const want = { from: `${from}T00:00:00.000Z`, to: '2026-11-30T23:59:59.999Z', team: '' };
    await vi.waitFor(() => expect(client.getResponseTimes).toHaveBeenLastCalledWith(want));
    expect(client.getVolume).toHaveBeenLastCalledWith(want);
    expect(csv()).toHaveAttribute(
      'href',
      `/api/reports/incidents.csv?from=${encodeURIComponent(want.from)}&to=${encodeURIComponent(want.to)}`,
    );
  });

  it('a preset replaces an invalid range, clearing the hint and re-enabling the CSV link', async () => {
    const client = setup();
    await screen.findByRole('cell', { name: 'api' });
    setDates('2026-11-10', '2026-11-01');
    expect(screen.getByRole('alert')).toHaveTextContent('at most 366 days');
    expect(csv()).not.toHaveAttribute('href');
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(screen.queryByText(/at most 366 days/)).not.toBeInTheDocument();
    expect(csv()).toHaveAttribute('href');
    await vi.waitFor(() =>
      expect(client.getResponseTimes).toHaveBeenLastCalledWith({ from: '2026-11-24T00:00:00.000Z', to: '2026-11-30T23:59:59.999Z', team: '' }),
    );
  });

  it('presets use the UTC day at click time, across month and year boundaries', async () => {
    setup();
    await screen.findByRole('cell', { name: 'api' });
    vi.setSystemTime(new Date('2026-11-30T23:30:00.000Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-24');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-30');
    vi.setSystemTime(new Date('2027-01-03T00:30:00.000Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    expect(screen.getByLabelText('From')).toHaveValue('2026-12-28');
    expect(screen.getByLabelText('To')).toHaveValue('2027-01-03');
  });
});
