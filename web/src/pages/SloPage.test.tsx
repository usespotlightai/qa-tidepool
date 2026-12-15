import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { browserTimeZone, formatTime } from '../format';
import { makeFakeClient, makeSlo, renderWithProviders } from '../test-utils';
import { SloPage } from './SloPage';

function renderPage(getSlo: () => Promise<ReturnType<typeof makeSlo>[]>) {
  return renderWithProviders(<SloPage />, { client: makeFakeClient({ getSlo: vi.fn(getSlo) }) });
}

describe('SloPage', () => {
  it('renders a row per service with bar, remaining and burn rates', async () => {
    renderPage(async () => [
      makeSlo(),
      makeSlo({ service_id: 2, service_name: 'db', slo_target: 99.5, burn_rate: { '1h': 3.25, '6h': 2 } }),
    ]);
    expect(await screen.findByRole('link', { name: 'api' })).toHaveAttribute('href', '/services/1');
    expect(screen.getByRole('link', { name: 'db' })).toHaveAttribute('href', '/services/2');
    expect(screen.getByText('99.9%')).toBeInTheDocument();
    expect(screen.getAllByText('99.950%')).toHaveLength(2);
    const bar = screen.getByRole('progressbar', { name: 'Error budget used for api' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getAllByText('Remaining: 25m')).toHaveLength(2);
    const row = screen.getByRole('link', { name: 'db' }).closest('tr') as HTMLElement;
    expect(within(row).getByText('3.3')).toBeInTheDocument();
    expect(within(row).getByText('2.0')).toBeInTheDocument();
    expect(screen.queryByText(/alert:/i)).not.toBeInTheDocument();
  });

  it('shows empty text', async () => {
    renderPage(async () => []);
    expect(await screen.findByText('No services found.')).toBeInTheDocument();
  });

  it('flags an overspent budget with a full bar and text', async () => {
    renderPage(async () => [makeSlo({ error_budget: { total_seconds: 600, used_seconds: 1320, remaining_seconds: -720 } })]);
    const bar = await screen.findByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText(/Over budget by 12m/)).toBeInTheDocument();
    expect(screen.queryByText(/Remaining/)).not.toBeInTheDocument();
  });

  it('shows an exhausted budget as full but not over', async () => {
    renderPage(async () => [makeSlo({ error_budget: { total_seconds: 600, used_seconds: 600, remaining_seconds: 0 } })]);
    expect(await screen.findByText('Budget exhausted')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(screen.queryByText(/Over budget/)).not.toBeInTheDocument();
  });

  it('shows the alert badge only when an alert is open', async () => {
    const triggered = '2026-11-20T10:00:00.000Z';
    renderPage(async () => [
      makeSlo({ alert: { id: 1, triggered_at: triggered, burn_rate_1h: 14.4, threshold: 10 } }),
      makeSlo({ service_id: 2, service_name: 'db' }),
    ]);
    const badge = await screen.findByText(/Alert: 14.4× burn/);
    expect(badge).toHaveTextContent(formatTime(triggered, browserTimeZone()));
    expect(screen.getAllByText(/Alert:/)).toHaveLength(1);
  });

  it('shows loading and error states', async () => {
    const { unmount } = renderPage(() => new Promise(() => {}));
    expect(screen.getByRole('status')).toBeInTheDocument();
    unmount();
    renderPage(() => Promise.reject(new Error('boom')));
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  describe('sort', () => {
    const eb = (used: number, total: number) => ({ total_seconds: total, used_seconds: used, remaining_seconds: total - used });
    const data = () => [
      makeSlo({ service_id: 1, service_name: 'alpha', error_budget: eb(100, 1000) }),
      makeSlo({ service_id: 2, service_name: 'bravo', error_budget: eb(500, 100000) }),
      makeSlo({ service_id: 3, service_name: 'charlie', error_budget: eb(600, 600) }),
      makeSlo({ service_id: 4, service_name: 'delta', error_budget: eb(1320, 600) }),
      makeSlo({ service_id: 5, service_name: 'echo', error_budget: eb(0, 0) }),
      makeSlo({ service_id: 6, service_name: 'Foxtrot', error_budget: eb(100, 1000) }),
    ];
    const names = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('link')[0]?.textContent);
    const select = () => screen.getByRole('combobox', { name: 'Sort by' });

    it('defaults to name order with no sort in the URL', async () => {
      renderPage(async () => data());
      await screen.findByRole('link', { name: 'alpha' });
      expect(names()).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo', 'Foxtrot']);
      expect(select()).toHaveValue('name');
      expect(screen.getByTestId('location')).toHaveTextContent('/');
      expect(screen.getByTestId('location').textContent).not.toContain('sort');
    });

    it('orders by fraction used with ?sort=budget, overspent first, ties by name', async () => {
      renderWithProviders(<SloPage />, { route: '/slo?sort=budget', client: makeFakeClient({ getSlo: vi.fn(async () => data()) }) });
      await screen.findByRole('link', { name: 'alpha' });
      expect(names()).toEqual(['delta', 'charlie', 'alpha', 'Foxtrot', 'bravo', 'echo']);
      expect(select()).toHaveValue('budget');
    });

    it('writes and removes ?sort= and keeps other params', async () => {
      renderWithProviders(<SloPage />, { route: '/slo?x=1', client: makeFakeClient({ getSlo: vi.fn(async () => data()) }) });
      await screen.findByRole('link', { name: 'alpha' });
      await userEvent.selectOptions(select(), 'budget');
      expect(screen.getByTestId('location')).toHaveTextContent('/slo?x=1&sort=budget');
      expect(names()[0]).toBe('delta');
      await userEvent.selectOptions(select(), 'name');
      expect(screen.getByTestId('location')).toHaveTextContent('/slo?x=1');
      expect(screen.getByTestId('location').textContent).not.toContain('sort');
      expect(names()[0]).toBe('alpha');
    });

    it('falls back to name order for an unknown sort', async () => {
      renderWithProviders(<SloPage />, { route: '/slo?sort=bogus', client: makeFakeClient({ getSlo: vi.fn(async () => data()) }) });
      await screen.findByRole('link', { name: 'alpha' });
      expect(names()[0]).toBe('alpha');
      expect(select()).toHaveValue('name');
    });
  });
});
