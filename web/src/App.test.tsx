import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App';
import { ApiProvider } from './api/ApiContext';
import { makeFakeClient, makeIncident, makePostmortem, makeService, makeSlo } from './test-utils';

function renderApp(route: string) {
  const client = makeFakeClient({
    listServices: vi.fn().mockResolvedValue([makeService()]),
    getSlo: vi.fn().mockResolvedValue([makeSlo()]),
    listIncidents: vi.fn().mockResolvedValue([makeIncident({ title: 'Boom' })]),
    getIncident: vi.fn().mockResolvedValue(makeIncident({ id: 7, title: 'Boom' })),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
    getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem()),
  });
  render(
    <ApiProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <AppRoutes />
      </MemoryRouter>
    </ApiProvider>,
  );
}

describe('App', () => {
  it('redirects / to the incident list', async () => {
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Incidents' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Boom' })).toBeInTheDocument();
  });

  it('has an Action items nav link to the page', async () => {
    renderApp('/incidents');
    expect(screen.getByRole('link', { name: 'Action items' })).toHaveAttribute('href', '/action-items');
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
});
