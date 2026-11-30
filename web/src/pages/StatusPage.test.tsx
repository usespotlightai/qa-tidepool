import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PublicIncident, PublicService, ServiceStatus } from '../api/types';
import { makeFakeClient, makePublicIncident, makePublicService, renderWithProviders } from '../test-utils';
import { StatusPage } from './StatusPage';

function renderPage(services: PublicService[] | Promise<never>, incidents: PublicIncident[] | Promise<never> = []) {
  const getPublicStatus = vi.fn().mockImplementation(() =>
    Array.isArray(services) ? Promise.resolve({ generated_at: '2026-11-30T10:00:00.000Z', services }) : services,
  );
  const getPublicIncidents = vi.fn().mockImplementation(() => (Array.isArray(incidents) ? Promise.resolve(incidents) : incidents));
  const client = makeFakeClient({ getPublicStatus, getPublicIncidents });
  renderWithProviders(<StatusPage />, { client, route: '/status' });
  return { client, getPublicStatus, getPublicIncidents };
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
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Loading');
  });

  it('shows an error', async () => {
    renderPage(Promise.reject(new Error('rate limited')));
    expect(await screen.findByRole('alert')).toHaveTextContent('rate limited');
    expect(await screen.findByText('No incidents in the last 90 days')).toBeInTheDocument();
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
      if (name !== 'getPublicStatus' && name !== 'getPublicIncidents') expect(fn).not.toHaveBeenCalled();
    }
  });

  describe('incidents section', () => {
    const section = async () => (await screen.findByRole('heading', { name: 'Incidents' })).closest('section') as HTMLElement;

    it('lists active incidents before resolved, keeping relative order', async () => {
      renderPage([svc(1, 'operational')], [
        makePublicIncident({ id: 1, title: 'R1', status: 'resolved' }),
        makePublicIncident({ id: 2, title: 'A1', status: 'monitoring' }),
        makePublicIncident({ id: 3, title: 'R2', status: 'resolved' }),
        makePublicIncident({ id: 4, title: 'A2', status: 'investigating' }),
      ]);
      const sec = await section();
      await within(sec).findByText('A1');
      const titles = Array.from(sec.querySelectorAll('strong')).map((e) => e.textContent);
      expect(titles).toEqual(['A1', 'A2', 'R1', 'R2']);
    });

    it('renders updates newest first with UTC time, service and badge', async () => {
      renderPage([svc(1, 'operational')], [
        makePublicIncident({
          title: 'DB slow',
          service_name: 'billing',
          status: 'resolved',
          updates: [
            { status: 'investigating', message: 'first msg', created_at: '2026-11-30T09:05:00.000Z' },
            { status: 'resolved', message: 'last msg', created_at: '2026-11-30T10:30:00.000Z' },
          ],
        }),
      ]);
      const sec = await section();
      await within(sec).findByText('DB slow');
      expect(within(sec).getByText('billing')).toBeInTheDocument();
      expect(sec.querySelector('.status-badge')).toHaveTextContent('resolved');
      const items = sec.querySelectorAll('ul ul > li');
      expect(items[0]).toHaveTextContent('resolved: last msg 2026-11-30 10:30 UTC');
      expect(items[1]).toHaveTextContent('investigating: first msg 2026-11-30 09:05 UTC');
    });

    it('shows the empty state', async () => {
      renderPage([svc(1, 'operational')], []);
      expect(await screen.findByText('No incidents in the last 90 days')).toBeInTheDocument();
    });

    it('incidents failure does not hide services', async () => {
      renderPage([svc(1, 'operational')], Promise.reject(new Error('incidents down')));
      expect(await screen.findByText('svc-1')).toBeInTheDocument();
      expect(screen.getByTestId('status-banner')).toBeInTheDocument();
      expect(within(await section()).getByRole('alert')).toHaveTextContent('incidents down');
    });

    it('services failure does not hide incidents', async () => {
      renderPage(Promise.reject(new Error('status down')), [makePublicIncident({ title: 'Still here' })]);
      expect(await screen.findByText('Still here')).toBeInTheDocument();
    });

    it('does not expose severity, assignee or owner', async () => {
      const leaky = { ...makePublicIncident({ title: 'Leak check' }), severity: 'SEV1', assignee: 'bob-secret', owner_email: 'own@secret.io' } as PublicIncident;
      renderPage([svc(1, 'operational')], [leaky]);
      await screen.findByText('Leak check');
      const text = document.body.textContent ?? '';
      expect(text).not.toMatch(/SEV1|bob-secret|own@secret\.io/);
      expect(text).not.toMatch(/severity|assignee|owner/i);
    });
  });
});
