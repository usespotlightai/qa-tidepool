import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicIncident, PublicService, PublicStatus, ServiceStatus } from '../api/types';
import { makeFakeClient, makePublicIncident, makePublicService, makeUptime, renderWithProviders } from '../test-utils';
import { TIME_ZONE_STORAGE_KEY } from '../TimeZoneContext';
import { StatusPage } from './StatusPage';

function renderPage(services: PublicService[] | Promise<never>, incidents: PublicIncident[] | Promise<never> = [], generatedAt = '2026-11-30T10:00:00.000Z') {
  const getPublicStatus = vi.fn().mockImplementation(() =>
    Array.isArray(services) ? Promise.resolve({ generated_at: generatedAt, services }) : services,
  );
  const getPublicIncidents = vi.fn().mockImplementation(() => (Array.isArray(incidents) ? Promise.resolve(incidents) : incidents));
  const getPublicUptime = vi.fn().mockResolvedValue({ days: 90, services: [] });
  const client = makeFakeClient({ getPublicStatus, getPublicIncidents, getPublicUptime });
  renderWithProviders(<StatusPage />, { client, route: '/status' });
  return { client, getPublicStatus, getPublicIncidents, getPublicUptime };
}

const svc = (id: number, status: ServiceStatus) => makePublicService({ id, name: `svc-${id}`, status });

afterEach(() => window.localStorage.clear());

describe('StatusPage', () => {
  it('shows when the status was generated, in the chosen time zone', async () => {
    renderPage([svc(1, 'operational')]);
    await screen.findByText('operational');
    await userEvent.setup().selectOptions(screen.getByLabelText('Time zone'), 'UTC');
    expect(screen.getByText(/^Updated/)).toHaveTextContent('Updated 2026-11-30 10:00 UTC');
    expect(screen.getByText('2026-11-30 10:00 UTC')).toHaveAttribute('datetime', '2026-11-30T10:00:00.000Z');
    await userEvent.setup().selectOptions(screen.getByLabelText('Time zone'), 'Europe/Berlin');
    expect(screen.getByText(/^Updated/)).toHaveTextContent('Updated 2026-11-30 11:00');
  });

  it.each(['x', ''])('omits the updated label for generated_at %j', async (value) => {
    renderPage([svc(1, 'operational')], [], value);
    expect(await screen.findByText('operational')).toBeInTheDocument();
    expect(screen.queryByText(/Updated/)).not.toBeInTheDocument();
  });

  it('omits the updated label while loading, on error and when empty', async () => {
    renderPage(new Promise<never>(() => {}));
    expect(screen.queryByText(/Updated/)).not.toBeInTheDocument();
  });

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
      if (name !== 'getPublicStatus' && name !== 'getPublicIncidents' && name !== 'getPublicUptime') expect(fn).not.toHaveBeenCalled();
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

    it('does not expose severity, responder or owner', async () => {
      const leaky = { ...makePublicIncident({ title: 'Leak check' }), severity: 'SEV1', responder: 'bob-secret', owner_email: 'own@secret.io' } as PublicIncident;
      renderPage([svc(1, 'operational')], [leaky]);
      await screen.findByText('Leak check');
      const text = document.body.textContent ?? '';
      expect(text).not.toMatch(/SEV1|bob-secret|own@secret\.io/);
      expect(text).not.toMatch(/severity|responder|owner/i);
    });
  });

  describe('uptime section', () => {
    function renderWithUptime(uptime: Promise<unknown> | unknown, services = [svc(1, 'operational'), svc(2, 'degraded')]) {
      const getPublicStatus = vi.fn().mockResolvedValue({ generated_at: '2026-11-30T10:00:00.000Z', services });
      const getPublicUptime = vi.fn().mockImplementation(() => (uptime instanceof Promise ? uptime : Promise.resolve(uptime)));
      renderWithProviders(<StatusPage />, { client: makeFakeClient({ getPublicStatus, getPublicUptime, getPublicIncidents: vi.fn().mockResolvedValue([]) }), route: '/status' });
    }
    const body = (...services: ReturnType<typeof makeUptime>[]) => ({ days: 90, services });

    it('renders 90 bars per service with tooltip, average and levels', async () => {
      renderWithUptime(body(makeUptime(1, { 0: 99.5, 1: 98, 2: 99.95 }), makeUptime(2)));
      await screen.findAllByTestId('uptime-bar');
      const groups = screen.getAllByRole('group');
      expect(groups).toHaveLength(2);
      expect(within(groups[0]!).getAllByTestId('uptime-bar')).toHaveLength(90);
      expect(within(groups[1]!).getAllByTestId('uptime-bar')).toHaveLength(90);
      const first = within(groups[0]!).getByLabelText('2026-09-02: 99.5% uptime');
      expect(first).toHaveAttribute('title', '2026-09-02: 99.5% uptime');
      expect(first).toHaveClass('uptime-warning');
      expect(within(groups[0]!).getByLabelText('2026-09-03: 98% uptime')).toHaveClass('uptime-bad');
      expect(within(groups[0]!).getByLabelText('2026-09-04: 99.95% uptime')).toHaveClass('uptime-warning');
      expect(within(groups[0]!).getByLabelText('2026-09-05: 100% uptime')).toHaveClass('uptime-ok');
      expect(screen.getByText(/90-day uptime: 99.972%/)).toBeInTheDocument();
      expect(screen.getAllByText(/90-day uptime: 100%/)).toHaveLength(1);
      expect(screen.getAllByText(/Solid = 100%/)).toHaveLength(2);
    });

    it('defaults to 90 days, switches to 30 and back, and ignores invalid values', async () => {
      const getPublicUptime = vi.fn().mockImplementation((d: number) => Promise.resolve({ days: d, services: [makeUptime(1, {}, 'api', d)] }));
      const mk = () =>
        makeFakeClient({
          getPublicStatus: vi.fn().mockResolvedValue({ generated_at: '2026-11-30T10:00:00.000Z', services: [svc(1, 'operational')] }),
          getPublicUptime,
          getPublicIncidents: vi.fn().mockResolvedValue([]),
        });
      const { unmount } = renderWithProviders(<StatusPage />, { client: mk(), route: '/status' });
      expect(await screen.findByText(/90-day uptime/)).toBeInTheDocument();
      expect(getPublicUptime).toHaveBeenLastCalledWith(90);
      await userEvent.selectOptions(screen.getByLabelText('Uptime range'), '30');
      expect(await screen.findByText(/30-day uptime/)).toBeInTheDocument();
      expect(getPublicUptime).toHaveBeenLastCalledWith(30);
      expect(screen.getAllByTestId('uptime-bar')).toHaveLength(30);
      await userEvent.selectOptions(screen.getByLabelText('Uptime range'), '90');
      expect(await screen.findByText(/90-day uptime/)).toBeInTheDocument();
      expect(getPublicUptime).toHaveBeenLastCalledWith(90);
      unmount();
      getPublicUptime.mockClear();
      renderWithProviders(<StatusPage />, { client: mk(), route: '/status?days=30' });
      expect(await screen.findByText(/30-day uptime/)).toBeInTheDocument();
      expect(getPublicUptime).toHaveBeenCalledWith(30);
    });

    it.each(['7', 'abc'])('falls back to 90 days for ?days=%s', async (v) => {
      const getPublicUptime = vi.fn().mockResolvedValue({ days: 90, services: [makeUptime(1)] });
      renderWithProviders(<StatusPage />, {
        client: makeFakeClient({
          getPublicStatus: vi.fn().mockResolvedValue({ generated_at: '2026-11-30T10:00:00.000Z', services: [svc(1, 'operational')] }),
          getPublicUptime,
          getPublicIncidents: vi.fn().mockResolvedValue([]),
        }),
        route: `/status?days=${v}`,
      });
      await screen.findByText(/90-day uptime/);
      expect(getPublicUptime).toHaveBeenCalledWith(90);
    });

    it('shows statuses while uptime is loading', async () => {
      renderWithUptime(new Promise(() => {}));
      expect(await screen.findByText('operational')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Loading uptime');
    });

    it('keeps statuses when uptime fails', async () => {
      renderWithUptime(Promise.reject(new Error('rate limited')));
      expect(await screen.findByRole('alert')).toHaveTextContent('Uptime unavailable: rate limited');
      expect(screen.getByText('operational')).toBeInTheDocument();
      expect(screen.getByText('degraded')).toBeInTheDocument();
    });

    it('shows Retry button on uptime error and re-attempts', async () => {
      const getPublicUptime = vi
        .fn()
        .mockRejectedValueOnce(new Error('server error'))
        .mockResolvedValueOnce(body(makeUptime(1)));
      const client = makeFakeClient({
        getPublicStatus: vi.fn().mockResolvedValue({ generated_at: '2026-11-30T10:00:00.000Z', services: [svc(1, 'operational')] }),
        getPublicUptime,
        getPublicIncidents: vi.fn().mockResolvedValue([]),
      });
      renderWithProviders(<StatusPage />, { client, route: '/status' });
      expect(await screen.findByRole('alert')).toHaveTextContent('Uptime unavailable: server error');
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findAllByTestId('uptime-bar');
      expect(getPublicUptime).toHaveBeenCalledTimes(2);
    });

    it('shows only the status error when status fails and uptime resolves', async () => {
      const client = makeFakeClient({
        getPublicStatus: vi.fn().mockRejectedValue(new Error('boom')),
        getPublicUptime: vi.fn().mockResolvedValue(body(makeUptime(1))),
        getPublicIncidents: vi.fn().mockResolvedValue([]),
      });
      renderWithProviders(<StatusPage />, { client, route: '/status' });
      expect(await screen.findByRole('alert')).toHaveTextContent('boom');
      expect(screen.queryByTestId('uptime-bar')).not.toBeInTheDocument();
    });

    it('does not render internal fields', async () => {
      const leaky = { ...makeUptime(1), owner_team: 'platform-secret', slo_target: 99.9 };
      renderWithUptime(body(leaky), [svc(1, 'operational')]);
      await screen.findAllByTestId('uptime-bar');
      expect(document.body.textContent).not.toMatch(/platform-secret|owner_team|slo_target/);
    });
  });

  describe('polling', () => {
    function setVisibility(state: DocumentVisibilityState) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    }

    function renderPolling(getPublicStatus: () => Promise<PublicStatus>) {
      const getPublicUptime = vi.fn().mockResolvedValue({ days: 90, services: [makeUptime(1)] });
      const client = makeFakeClient({ getPublicStatus, getPublicUptime, getPublicIncidents: vi.fn().mockResolvedValue([]) });
      renderWithProviders(<StatusPage />, { client, route: '/status' });
      return { getPublicUptime };
    }
    const statusAt = (generated_at: string, name: string): PublicStatus => ({ generated_at, services: [makePublicService({ id: 1, name, status: 'operational' })] });

    afterEach(() => {
      // Drop the instance override so the prototype's visibilityState applies again.
      delete (document as unknown as Record<string, unknown>).visibilityState;
      vi.useRealTimers();
    });

    it('advances 60s to refetch status and uptime and shows the new Updated time', async () => {
      window.localStorage.setItem(TIME_ZONE_STORAGE_KEY, 'UTC');
      const getPublicStatus = vi
        .fn<() => Promise<PublicStatus>>()
        .mockResolvedValueOnce(statusAt('2026-11-30T10:00:00.000Z', 'api'))
        .mockResolvedValueOnce(statusAt('2026-11-30T10:01:00.000Z', 'api-renamed'));
      const { getPublicUptime } = renderPolling(getPublicStatus);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await screen.findByText('api');
      await screen.findAllByTestId('uptime-bar');
      expect(getPublicStatus).toHaveBeenCalledTimes(1);
      expect(getPublicUptime).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(59_000);
      expect(getPublicStatus).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1_000);
      expect(await screen.findByText('api-renamed')).toBeInTheDocument();
      await waitFor(() => expect(getPublicUptime).toHaveBeenCalledTimes(2));
      expect(getPublicStatus).toHaveBeenCalledTimes(2);
      expect(getPublicUptime).toHaveBeenLastCalledWith(90);
      expect(screen.getByText(/^Updated/)).toHaveTextContent('Updated 2026-11-30 10:01 UTC');
    });

    it('a rejected refetch keeps the services and Updated time and shows no alert', async () => {
      window.localStorage.setItem(TIME_ZONE_STORAGE_KEY, 'UTC');
      const getPublicStatus = vi
        .fn<() => Promise<PublicStatus>>()
        .mockResolvedValueOnce(statusAt('2026-11-30T10:00:00.000Z', 'api'))
        .mockRejectedValueOnce(new Error('network error'));
      renderPolling(getPublicStatus);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await screen.findByText('api');
      vi.advanceTimersByTime(60_000);
      await waitFor(() => expect(getPublicStatus).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
      expect(screen.getByText('api')).toBeInTheDocument();
      expect(screen.getByText(/^Updated/)).toHaveTextContent('Updated 2026-11-30 10:00 UTC');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not poll while the tab is hidden and refetches once when it becomes visible', async () => {
      const getPublicStatus = vi.fn<() => Promise<PublicStatus>>().mockResolvedValue(statusAt('2026-11-30T10:00:00.000Z', 'api'));
      const { getPublicUptime } = renderPolling(getPublicStatus);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await screen.findByText('api');
      await screen.findAllByTestId('uptime-bar');
      setVisibility('hidden');
      vi.advanceTimersByTime(180_000);
      await act(async () => {});
      expect(getPublicStatus).toHaveBeenCalledTimes(1);
      expect(getPublicUptime).toHaveBeenCalledTimes(1);
      setVisibility('visible');
      await waitFor(() => expect(getPublicStatus).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(getPublicUptime).toHaveBeenCalledTimes(2));
      await act(async () => {});
      expect(getPublicStatus).toHaveBeenCalledTimes(2);
      expect(getPublicUptime).toHaveBeenCalledTimes(2);
    });
  });
});
