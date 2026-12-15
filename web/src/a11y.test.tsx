// Accessibility (axe) checks over every page, plus the Layout/nav.
//
// jsdom has no layout engine or computed-colour pipeline, so axe's `color-contrast` rule is
// unreliable here and is disabled. Contrast is checked from the declared colours in
// styles.css by contrast.test.ts instead.
//
// Page-level rules (`region`, `page-has-heading-one`, `landmark-*`) stay enabled: pages render
// into a fragment inside <main> in the real app but into a bare <div> here, so they may report
// noise; whatever is reported is recorded in KNOWN_VIOLATIONS like everything else.
//
// KNOWN_VIOLATIONS records, per page, axe rule id -> number of violating nodes today. A rule
// not in the map, or a higher count, fails. A listed rule that no longer occurs (or occurs
// less) fails too, so fix tasks must delete/lower the entry.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { Outlet, Route, Routes } from 'react-router-dom';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from './api/ApiContext';
import type { ApiClient } from './api/client';
import { Layout } from './Layout';
import { ActionItemsPage } from './pages/ActionItemsPage';
import { ChannelsPage } from './pages/ChannelsPage';
import { IncidentDetailPage } from './pages/IncidentDetailPage';
import { IncidentsPage } from './pages/IncidentsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PostmortemPage } from './pages/PostmortemPage';
import { ServiceDetailPage } from './pages/ServiceDetailPage';
import { ServicesPage } from './pages/ServicesPage';
import { SloPage } from './pages/SloPage';
import { StatusPage } from './pages/StatusPage';
import { WebhookDeliveriesPage } from './pages/WebhookDeliveriesPage';
import {
  makeActionItem, makeAttempt, makeChannel, makeSlackChannel, makeDelivery, makeFakeClient, makeIncident, makeMaintenance, makeOnCall, makePostmortem, makeServiceStats,
  makePublicIncident, makePublicService, makeRotation, makeService, makeSlo, makeUptime, makeWebhook, renderWithProviders,
} from './test-utils';

type Counts = Record<string, number>;

const KNOWN_VIOLATIONS: Record<string, Counts> = {
  // Notifications: a <h3> follows the page <h1> with no <h2> in between.
  Notifications: { 'heading-order': 1 },
};

// axe probes canvas for icon ligatures; jsdom has no canvas and logs "not implemented" noise.
HTMLCanvasElement.prototype.getContext = () => null;

interface Found {
  count: number;
  selector: string;
}

async function runAxe(container: HTMLElement): Promise<Map<string, Found>> {
  const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  const found = new Map<string, Found>();
  for (const v of results.violations) {
    found.set(v.id, { count: v.nodes.length, selector: String(v.nodes[0]?.target[0] ?? '') });
  }
  return found;
}

const service = makeService();
const incident = makeIncident({ owner_name: 'Ada', owner_email: 'ada@example.com', responder: 'Ada' });

const clientBase = (): Partial<ApiClient> => ({
  listServices: vi.fn().mockResolvedValue([service]),
  listIncidents: vi.fn().mockResolvedValue([incident, makeIncident({ id: 2, title: 'Other', status: 'resolved', severity: 'SEV1' })]),
  listIncidentsPage: vi.fn().mockResolvedValue({ items: [incident, makeIncident({ id: 2, title: 'Other', status: 'resolved', severity: 'SEV1' })], next_cursor: null }),
  getIncident: vi.fn().mockResolvedValue(incident),
  listTimeline: vi.fn().mockResolvedValue([
    { id: 1, incident_id: 1, kind: 'note', body: 'A note', author: 'Ada', created_at: '2026-01-01T10:00:00.000Z' },
    { id: 2, incident_id: 1, kind: 'status_change', body: 'acknowledged', author: null, created_at: '2026-01-01T10:05:00.000Z' },
  ]),
  listEscalations: vi.fn().mockResolvedValue([
    { id: 1, incident_id: 1, from_name: 'Ada', to_name: 'Grace', to_email: 'grace@example.com', created_at: '2026-01-01T10:10:00.000Z' },
  ]),
  listActionItems: vi.fn().mockResolvedValue([makeActionItem(), makeActionItem({ id: 2, title: 'Late', overdue: true })]),
  getIncidentPostmortem: vi.fn().mockResolvedValue(makePostmortem({ summary: 'sum' })),
  getService: vi.fn().mockResolvedValue(service),
  getServiceRotation: vi.fn().mockResolvedValue(makeRotation()),
  getServiceOnCall: vi.fn().mockResolvedValue(makeOnCall()),
  getServiceStats: vi.fn().mockResolvedValue(makeServiceStats()),
  listServiceIncidents: vi.fn().mockResolvedValue([]),
  listMaintenance: vi.fn().mockResolvedValue([makeMaintenance(), makeMaintenance({ id: 2, title: 'Old', state: 'canceled', canceled_at: '2026-11-30T11:00:00.000Z' })]),
  listChannels: vi.fn().mockResolvedValue([makeChannel(), makeSlackChannel()]),
  getSlo: vi.fn().mockResolvedValue([makeSlo()]),
  listWebhooks: vi.fn().mockResolvedValue([makeWebhook(), makeWebhook({ id: 2, paused: true, url: 'https://example.com/two' })]),
  getWebhook: vi.fn().mockResolvedValue(makeWebhook()),
  listWebhookDeliveries: vi.fn().mockResolvedValue([
    makeDelivery({ id: 3, attempt_count: 1, attempts: [makeAttempt()] }),
    makeDelivery({ id: 2, status: 'failed', attempts: [] }),
  ]),
  getPublicStatus: vi.fn().mockResolvedValue({ generated_at: '2026-11-30T10:00:00.000Z', services: [makePublicService()] }),
  getPublicUptime: vi.fn().mockResolvedValue({ days: 90, services: [makeUptime(1, { 5: 90, 6: 0 })] }),
  getPublicIncidents: vi.fn().mockResolvedValue([makePublicIncident()]),
});

interface PageCase {
  name: string;
  route: string;
  path: string;
  element: React.ReactNode;
  ready: () => Promise<unknown>;
  after?: () => Promise<void>;
}

const PAGES: PageCase[] = [
  { name: 'Layout', route: '/incidents', path: '/incidents', element: <Layout />, ready: () => screen.findByText('Tidepool') },
  { name: 'Incidents', route: '/incidents', path: '/incidents', element: <IncidentsPage />, ready: () => screen.findByText('Something broke') },
  {
    name: 'Incidents (new incident form open)',
    route: '/incidents',
    path: '/incidents',
    element: <IncidentsPage />,
    ready: () => screen.findByText('Something broke'),
    after: async () => {
      await userEvent.click(screen.getByRole('button', { name: 'New incident' }));
      await userEvent.click(screen.getByRole('button', { name: 'Create incident' }));
      await screen.findByText('Enter a title');
    },
  },
  { name: 'IncidentDetail', route: '/incidents/1', path: '/incidents/:id', element: <IncidentDetailPage />, ready: () => screen.findByText('A note') },
  { name: 'Postmortem', route: '/incidents/1/postmortem', path: '/incidents/:id/postmortem', element: <PostmortemPage />, ready: () => screen.findByText(/first entry/) },
  { name: 'ActionItems', route: '/action-items', path: '/action-items', element: <ActionItemsPage />, ready: () => screen.findByText('Late') },
  { name: 'Services', route: '/services', path: '/services', element: <ServicesPage />, ready: () => screen.findByText('api') },
  { name: 'Services (unknown team filter)', route: '/services?team=ghost', path: '/services', element: <ServicesPage />, ready: () => screen.findByRole('button', { name: 'Clear filter' }) },
  { name: 'ServiceDetail', route: '/services/1', path: '/services/:id', element: <ServiceDetailPage />, ready: () => screen.findByText('DB upgrade') },
  {
    name: 'ServiceDetail (editing maintenance)',
    route: '/services/1',
    path: '/services/:id',
    element: <ServiceDetailPage />,
    ready: () => screen.findByText('DB upgrade'),
    after: async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Edit DB upgrade' }));
      await screen.findByRole('form', { name: 'Edit DB upgrade' });
    },
  },
  { name: 'Notifications', route: '/notifications', path: '/notifications', element: <NotificationsPage />, ready: () => screen.findByText('https://example.com/two') },
  { name: 'Channels', route: '/teams/platform/channels', path: '/teams/:team/channels', element: <ChannelsPage />, ready: () => screen.findByText('oncall@example.com') },
  { name: 'Slo', route: '/slo', path: '/slo', element: <SloPage />, ready: () => screen.findByRole('heading', { level: 1 }) },
  { name: 'Status', route: '/status', path: '/status', element: <StatusPage />, ready: () => screen.findByText('Elevated errors') },
  { name: 'WebhookDeliveries (menu closed)', route: '/notifications/1', path: '/notifications/:id', element: <WebhookDeliveriesPage />, ready: () => screen.findByLabelText('Attempts for delivery 3') },
  {
    name: 'WebhookDeliveries (menu open)',
    route: '/notifications/1',
    path: '/notifications/:id',
    element: <WebhookDeliveriesPage />,
    ready: () => screen.findByLabelText('Attempts for delivery 3'),
    after: async () => {
      await userEvent.click(screen.getByLabelText('Attempts for delivery 3'));
      await userEvent.click(screen.getByLabelText('Attempts for delivery 2'));
      await within(document.body).findByText('No attempts yet.');
    },
  },
  { name: 'NotFound', route: '/no-such-page', path: '*', element: <NotFoundPage />, ready: () => screen.findByRole('heading', { name: 'Page not found' }) },
];

const observed = new Map<string, Map<string, Found>>();

async function scan(page: PageCase): Promise<Map<string, Found>> {
  const client = makeFakeClient(clientBase());
  const routed =
    page.name === 'Layout' ? (
      <Routes>
        <Route element={<Layout />}>
          <Route path={page.path} element={<p>content</p>} />
        </Route>
      </Routes>
    ) : (
      <Routes>
        <Route path={page.path} element={page.element} />
      </Routes>
    );
  const { container } = renderWithProviders(routed, { route: page.route, client });
  await page.ready();
  await page.after?.();
  const found = await runAxe(container);
  observed.set(page.name, found);
  return found;
}

describe('axe: every page', () => {
  it.each(PAGES)('$name has no new violations', async (page) => {
    const found = await scan(page);
    const known = KNOWN_VIOLATIONS[page.name] ?? {};
    for (const [rule, { count, selector }] of found) {
      const allowed = known[rule];
      expect(allowed, `new axe rule "${rule}" on ${page.name} (${count} nodes, e.g. ${selector})`).toBeDefined();
      expect(count, `${rule} on ${page.name} now has more violating nodes than recorded`).toBeLessThanOrEqual(allowed ?? 0);
    }
  });

  it.each(PAGES)('$name known violations still occur', async (page) => {
    const found = await scan(page);
    for (const [rule, recorded] of Object.entries(KNOWN_VIOLATIONS[page.name] ?? {})) {
      const now = found.get(rule)?.count ?? 0;
      expect(now, now === 0 ? `remove ${rule} from KNOWN_VIOLATIONS.${page.name}` : `lower ${rule} on ${page.name} to ${now}`).toBe(recorded);
    }
  });

  afterAll(() => {
    const rows = [...observed].flatMap(([page, found]) =>
      [...found].map(([rule, { count, selector }]) => ({ page, rule, count, selector })),
    );
    console.table(rows);
  });
});
