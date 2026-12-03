import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

function setup(watchers: string[], overrides = {}) {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(makeIncident({ watchers })),
    listServices: vi.fn().mockResolvedValue([makeService()]),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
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

const box = () => screen.findByRole('textbox', { name: /watchers, one email per line/i });
const save = () => screen.getByRole('button', { name: 'Save watchers' });

describe('incident watchers', () => {
  it('shows existing watchers', async () => {
    setup(['a@example.com', 'b@example.com']);
    expect(await screen.findByText('a@example.com', { selector: 'li' })).toBeInTheDocument();
    expect(await box()).toHaveValue('a@example.com\nb@example.com');
  });

  it('shows the empty state', async () => {
    setup([]);
    expect(await screen.findByText('No watchers.')).toBeInTheDocument();
  });

  it('saves the parsed list, shows the normalised result and does not refetch', async () => {
    const setIncidentWatchers = vi.fn().mockResolvedValue(makeIncident({ watchers: ['a@example.com', 'b@example.com'] }));
    const { client, invalidate } = setup([], { setIncidentWatchers });
    const user = userEvent.setup();
    await user.type(await box(), 'b@example.com, a@example.com\n\n  ');
    await user.click(save());
    await waitFor(() => expect(setIncidentWatchers).toHaveBeenCalledWith(1, ['b@example.com', 'a@example.com']));
    expect(await screen.findByText('a@example.com', { selector: 'li' })).toBeInTheDocument();
    expect(await box()).toHaveValue('a@example.com\nb@example.com');
    expect(client.getIncident).toHaveBeenCalledTimes(1);
    expect(invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey)).not.toContainEqual(queryKeys.incidents.all);
  });

  it('shows a server error and keeps the typed text', async () => {
    const setIncidentWatchers = vi.fn().mockRejectedValue(new ApiError(400, 'watchers: invalid email'));
    setup([], { setIncidentWatchers });
    const user = userEvent.setup();
    await user.type(await box(), 'nope');
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('watchers: invalid email');
    expect(await box()).toHaveValue('nope');
  });

  it('rejects more than 20 distinct entries without a request', async () => {
    const setIncidentWatchers = vi.fn();
    setup([], { setIncidentWatchers });
    const many = Array.from({ length: 21 }, (_, i) => `u${i}@example.com`).join(',');
    await userEvent.setup().click(await box());
    await userEvent.setup().paste(many);
    await userEvent.setup().click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('At most 20');
    expect(setIncidentWatchers).not.toHaveBeenCalled();
  });

  it('sends [] when cleared', async () => {
    const setIncidentWatchers = vi.fn().mockResolvedValue(makeIncident({ watchers: [] }));
    setup(['a@example.com'], { setIncidentWatchers });
    const user = userEvent.setup();
    await user.clear(await box());
    await user.click(save());
    await waitFor(() => expect(setIncidentWatchers).toHaveBeenCalledWith(1, []));
    expect(await screen.findByText('No watchers.')).toBeInTheDocument();
  });
});
