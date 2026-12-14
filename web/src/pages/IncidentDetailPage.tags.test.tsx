import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { queryKeys } from '../api/queryKeys';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

function setup(tags: string[], overrides = {}) {
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(makeIncident({ tags })),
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

const input = () => screen.findByRole('textbox', { name: /new tag/i });
const save = () => screen.getByRole('button', { name: 'Save tags' });

async function add(user: ReturnType<typeof userEvent.setup>, tag: string) {
  await user.type(await input(), tag);
  await user.click(screen.getByRole('button', { name: 'Add tag' }));
}

describe('incident tags', () => {
  it('adds a tag and saves the set', async () => {
    const setIncidentTags = vi.fn().mockResolvedValue(makeIncident({ tags: ['db', 'prod'] }));
    setup(['db'], { setIncidentTags });
    const user = userEvent.setup();
    await add(user, ' prod ');
    await user.click(save());
    await waitFor(() => expect(setIncidentTags).toHaveBeenCalledWith(1, ['db', 'prod']));
  });

  it('removes a tag and saves', async () => {
    const setIncidentTags = vi.fn().mockResolvedValue(makeIncident({ tags: ['prod'] }));
    setup(['db', 'prod'], { setIncidentTags });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Remove tag db' }));
    await user.click(save());
    await waitFor(() => expect(setIncidentTags).toHaveBeenCalledWith(1, ['prod']));
  });

  it('ignores a duplicate add', async () => {
    setup(['db']);
    await add(userEvent.setup(), 'db');
    expect(save()).toBeDisabled();
  });

  it('disables Save when unchanged', async () => {
    setup(['db']);
    await input();
    expect(save()).toBeDisabled();
  });

  it('shows the API message and keeps the draft on error', async () => {
    const setIncidentTags = vi.fn().mockRejectedValue(new ApiError(400, 'invalid request: tags: bad tag'));
    setup([], { setIncidentTags });
    const user = userEvent.setup();
    await add(user, 'Bad');
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid request: tags: bad tag');
    expect(screen.getByRole('button', { name: 'Remove tag Bad' })).toBeInTheDocument();
  });

  it('invalidates the timeline and lists after saving', async () => {
    const setIncidentTags = vi.fn().mockResolvedValue(makeIncident({ tags: ['db'] }));
    const { invalidate } = setup([], { setIncidentTags });
    const user = userEvent.setup();
    await add(user, 'db');
    await user.click(save());
    await waitFor(() => expect(setIncidentTags).toHaveBeenCalled());
    await waitFor(() => {
      const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey);
      expect(keys).toContainEqual(queryKeys.incidents.timeline(1));
      expect(keys).toContainEqual(queryKeys.incidents.lists());
    });
  });
});
