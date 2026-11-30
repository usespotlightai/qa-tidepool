import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PublicService, ServiceStatus } from '../api/types';
import { makeFakeClient, makePublicService, renderWithProviders } from '../test-utils';
import { StatusPage } from './StatusPage';

function renderPage(services: PublicService[] | Promise<never>) {
  const getPublicStatus = vi.fn().mockImplementation(() =>
    Array.isArray(services) ? Promise.resolve({ generated_at: '2026-11-30T10:00:00.000Z', services }) : services,
  );
  const client = makeFakeClient({ getPublicStatus });
  renderWithProviders(<StatusPage />, { client, route: '/status' });
  return { client, getPublicStatus };
}

const svc = (id: number, status: ServiceStatus) => makePublicService({ id, name: `svc-${id}`, status });

describe('StatusPage', () => {
  it('renders the header and a badge per status', async () => {
    renderPage([svc(1, 'operational'), svc(2, 'degraded'), svc(3, 'outage'), svc(4, 'maintenance')]);
    expect(screen.getByRole('heading', { name: 'Tidepool status' })).toBeInTheDocument();
    for (const s of ['operational', 'degraded', 'outage', 'maintenance']) {
      expect(await screen.findByText(s)).toBeInTheDocument();
    }
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });

  it.each<[ServiceStatus[], string]>([
    [['outage', 'degraded', 'maintenance', 'operational'], 'Service outage'],
    [['degraded', 'maintenance', 'operational'], 'Some services degraded'],
    [['maintenance', 'operational'], 'Scheduled maintenance'],
    [['operational', 'operational'], 'All systems operational'],
  ])('banner precedence for %j', async (statuses, text) => {
    renderPage(statuses.map((s, i) => svc(i + 1, s)));
    expect(await screen.findByTestId('status-banner')).toHaveTextContent(text);
  });

  it('shows loading, error and empty states', async () => {
    renderPage(new Promise<never>(() => {}));
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('shows an error', async () => {
    renderPage(Promise.reject(new Error('rate limited')));
    expect(await screen.findByRole('alert')).toHaveTextContent('rate limited');
  });

  it('shows the empty message', async () => {
    renderPage([]);
    expect(await screen.findByText('No services to report.')).toBeInTheDocument();
  });

  it('renders maintenance titles with UTC times', async () => {
    const w = (title: string, a: string, b: string) => ({ title, description: 'secret detail', starts_at: a, ends_at: b });
    renderPage([
      makePublicService({ id: 1, name: 'a', status: 'maintenance', active_maintenance: w('DB upgrade', '2026-11-30T09:00:00.000Z', '2026-11-30T11:30:00.000Z') }),
      makePublicService({ id: 2, name: 'b', next_maintenance: w('Cert rotation', '2026-12-02T01:00:00.000Z', '2026-12-02T02:00:00.000Z') }),
    ]);
    expect(await screen.findByText('Maintenance: DB upgrade until 2026-11-30 11:30 UTC')).toBeInTheDocument();
    expect(screen.getByText(/Next maintenance: Cert rotation 2026-12-02 01:00 UTC – 2026-12-02 02:00 UTC/)).toBeInTheDocument();
    expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument();
  });

  it('does not render internal fields and only calls getPublicStatus', async () => {
    const leaky = { ...makePublicService({ name: 'api' }), owner_team: 'platform-secret', priority: 99 } as PublicService;
    const { client, getPublicStatus } = renderPage([leaky]);
    await screen.findByText('api');
    expect(document.body.textContent).not.toMatch(/platform-secret|99/);
    expect(document.body.textContent).not.toContain('2026-11-30T10:00');
    expect(getPublicStatus).toHaveBeenCalledTimes(1);
    for (const [name, fn] of Object.entries(client)) {
      if (name !== 'getPublicStatus') expect(fn).not.toHaveBeenCalled();
    }
  });
});
