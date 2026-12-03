import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../api/queryKeys';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';
import { IncidentsPage } from './IncidentsPage';

function setup(initial: ReturnType<typeof makeIncident>, overrides = {}) {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(initial),
    listServices: vi.fn().mockResolvedValue([makeService()]),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
    listIncidents: vi.fn().mockResolvedValue([initial]),
    ...overrides,
  });
  const queryClient = makeTestQueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  renderWithProviders(
    <Routes>
      <Route path="/incidents/:id" element={<IncidentDetailPage />} />
    </Routes>,
    { route: '/incidents/1', client, queryClient },
  );
  return { client, invalidate };
}

const invalidatedKeys = (invalidate: { mock: { calls: unknown[][] } }): unknown[] =>
  invalidate.mock.calls.map(([filters]) => (filters as { queryKey: unknown }).queryKey);

describe.each([
  ['acknowledge', 'Acknowledge', makeIncident({ status: 'triggered' }), 'acknowledgeIncident', 'acknowledged'],
  ['resolve', 'Resolve', makeIncident({ status: 'acknowledged' }), 'resolveIncident', 'resolved'],
] as const)('%s invalidation', (_name, label, initial, method, nextStatus) => {
  it('invalidates the timeline, escalations and incident lists, and shows the new status', async () => {
    const updated = makeIncident({ status: nextStatus });
    const { client, invalidate } = setup(initial, { [method]: vi.fn().mockResolvedValue(updated) });
    await userEvent.setup().click(await screen.findByRole('button', { name: label }));
    expect(await screen.findByText(nextStatus)).toBeInTheDocument();
    const keys = invalidatedKeys(invalidate);
    expect(keys).toContainEqual(queryKeys.incidents.timeline(1));
    expect(keys).toContainEqual(queryKeys.incidents.escalations(1));
    expect(keys).toContainEqual(queryKeys.incidents.lists());
    expect(keys).toContainEqual(queryKeys.slo.all);
    await waitFor(() => expect(client.listTimeline).toHaveBeenCalledTimes(2));
    expect(client.listEscalations).toHaveBeenCalledTimes(2);
  });

  it('on a 409 shows the error and invalidates the incident detail', async () => {
    const { invalidate } = setup(initial, { [method]: vi.fn().mockRejectedValue(new Error('conflict')) });
    await userEvent.setup().click(await screen.findByRole('button', { name: label }));
    expect(await screen.findByRole('alert')).toHaveTextContent('conflict');
    expect(invalidatedKeys(invalidate)).toContainEqual(queryKeys.incidents.detail(1));
  });
});

describe('failed refresh after a transition', () => {
  it('keeps the page and says the timeline could not be refreshed', async () => {
    const updated = makeIncident({ status: 'acknowledged' });
    const listTimeline = vi.fn().mockResolvedValueOnce([]).mockRejectedValue(new Error('429'));
    setup(makeIncident({ status: 'triggered' }), { acknowledgeIncident: vi.fn().mockResolvedValue(updated), listTimeline });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Acknowledge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Status updated, but the timeline or escalations could not be refreshed');
    expect(screen.getByText('acknowledged')).toBeInTheDocument();
  });
});

describe('incident list after a transition', () => {
  it('refetches a mounted incidents list', async () => {
    const client = makeFakeClient({
      getIncident: vi.fn().mockResolvedValue(makeIncident({ status: 'triggered' })),
      acknowledgeIncident: vi.fn().mockResolvedValue(makeIncident({ status: 'acknowledged' })),
      listServices: vi.fn().mockResolvedValue([makeService()]),
      listTimeline: vi.fn().mockResolvedValue([]),
      listEscalations: vi.fn().mockResolvedValue([]),
      listIncidentsPage: vi.fn().mockResolvedValue({ items: [makeIncident({ title: 'Listed' })], next_cursor: null }),
    });
    renderWithProviders(
      <Routes>
        <Route
          path="/incidents/:id"
          element={
            <>
              <IncidentDetailPage />
              <IncidentsPage />
            </>
          }
        />
      </Routes>,
      { route: '/incidents/1', client },
    );
    await screen.findByText('Listed');
    expect(client.listIncidentsPage).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => expect(client.listIncidentsPage).toHaveBeenCalledTimes(2));
  });
});
