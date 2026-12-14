import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App';
import { ApiProvider } from './api/ApiContext';
import { makeTestQueryClient, makeFakeClient, makeIncident, makePostmortem, makePublicService, makeResponseTimes, makeService, makeSlo, makeVolume } from './test-utils';

function renderApp(route: string) {
  const client = makeFakeClient({
    listServices: vi.fn().mockResolvedValue([makeService()]),
    listWebhooks: vi.fn().mockResolvedValue([]),
    getSlo: vi.fn().mockResolvedValue([makeSlo()]),
    getResponseTimes: vi.fn().mockResolvedValue(makeResponseTimes()),
    getVolume: vi.fn().mockResolvedValue(makeVolume()),
    getPublicIncidents: vi.fn().mockResolvedValue([]),
    getPublicStatus: vi.fn().mockResolvedValue({ generated_at: '2026-11-30T10:00:00.000Z', services: [makePublicService()] }),
    listIncidents: vi.fn().mockResolvedValue([makeIncident({ title: 'Boom' })]),
    listIncidentsPage: vi.fn().mockResolvedValue({ items: [makeIncident({ title: 'Boom' })], next_cursor: null }),
    getIncident: vi.fn().mockResolvedValue(makeIncident({ id: 7, title: 'Boom' })),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
    getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem()),
  });
  render(
    <QueryClientProvider client={makeTestQueryClient()}>
<ApiProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <AppRoutes />
      </MemoryRouter>
    </ApiProvider>
</QueryClientProvider>,
  );
}

describe('App', () => {
  it.each([
    ['/incidents', 'Incidents · Tidepool'],
    ['/incidents/7', 'Incident #7 · Tidepool'],
    ['/incidents/abc', 'Incident · Tidepool'],
    ['/incidents/7/postmortem', 'Postmortem · Incident #7 · Tidepool'],
    ['/services', 'Services · Tidepool'],
    ['/services/1', 'Service · Tidepool'],
    ['/action-items', 'Action items · Tidepool'],
    ['/slo', 'SLO · Tidepool'],
    ['/reports', 'Reports · Tidepool'],
    ['/notifications', 'Notifications · Tidepool'],
    ['/notifications/3', 'Notification #3 · Tidepool'],
    ['/teams/platform/channels', 'Channels · platform · Tidepool'],
    ['/status', 'Status · Tidepool'],
    ['/no-such-page', 'Page not found · Tidepool'],
  ])('sets the tab title on %s', (route, title) => {
    document.title = 'stale';
    renderApp(route);
    expect(document.title).toBe(title);
  });

  it('renders /status without the internal nav', async () => {
    renderApp('/status');
    expect(await screen.findByRole('heading', { name: 'Tidepool status' })).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    for (const n of ['Incidents', 'Services', 'Action items', 'SLO']) {
      expect(screen.queryByRole('link', { name: n })).not.toBeInTheDocument();
    }
  });

  it('shows the internal nav on /incidents', async () => {
    renderApp('/incidents');
    for (const n of ['Incidents', 'Services', 'Action items', 'SLO']) {
      expect(screen.getByRole('link', { name: n })).toBeInTheDocument();
    }
  });

  it('makes Skip to content the first tab stop on /incidents', async () => {
    renderApp('/incidents');
    await userEvent.setup().tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
  });

  it('points the skip link at the main area', async () => {
    renderApp('/incidents');
    const link = screen.getByRole('link', { name: 'Skip to content' });
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard('{Enter}');
    // jsdom does not move focus on in-page anchor navigation, so check the wiring instead.
    expect(link).toHaveAttribute('href', '#main-content');
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(document.querySelectorAll('#main-content')).toHaveLength(1);
  });

  it('renders no skip link on /status', async () => {
    renderApp('/status');
    expect(await screen.findByRole('heading', { name: 'Tidepool status' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Skip to content' })).not.toBeInTheDocument();
  });

  it('redirects / to the incident list', async () => {
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Incidents' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Boom' })).toBeInTheDocument();
  });

  it('has an Action items nav link to the page', async () => {
    renderApp('/incidents');
    expect(screen.getByRole('link', { name: 'Action items' })).toHaveAttribute('href', '/action-items');
  });

  it('navigates to the Reports page via the nav bar', async () => {
    renderApp('/incidents');
    await userEvent.setup().click(screen.getByRole('link', { name: 'Reports' }));
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeInTheDocument();
  });

  it('navigates to the SLO page via the nav bar', async () => {
    renderApp('/incidents');
    await userEvent.setup().click(screen.getByRole('link', { name: 'SLO' }));
    expect(await screen.findByRole('heading', { name: 'SLO' })).toBeInTheDocument();
  });

  it('navigates between pages via the nav bar', async () => {
    renderApp('/incidents');
    await userEvent.setup().click(screen.getByRole('link', { name: 'Services' }));
    expect(await screen.findByRole('heading', { name: 'Services' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('link', { name: 'Incidents' }));
    expect(await screen.findByRole('heading', { name: 'Incidents' })).toBeInTheDocument();
  });

  it('renders the incident detail page', async () => {
    renderApp('/incidents/7');
    expect(await screen.findByRole('heading', { name: 'Boom' })).toBeInTheDocument();
  });

  it('renders the postmortem page', async () => {
    renderApp('/incidents/7/postmortem');
    expect(await screen.findByRole('heading', { name: 'Postmortem' })).toBeInTheDocument();
  });

  it('navigates to notifications from the nav', async () => {
    renderApp('/incidents');
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Notifications' }));
    expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeInTheDocument();
  });

  it('shows the not-found page on unknown URLs', async () => {
    renderApp('/no-such-page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to incidents' })).toHaveAttribute('href', '/incidents');
    for (const n of ['Incidents', 'Services', 'Action items', 'SLO']) {
      expect(screen.getByRole('link', { name: n })).toBeInTheDocument();
    }
  });
});
