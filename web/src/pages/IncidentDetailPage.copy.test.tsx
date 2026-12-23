import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeFakeClient, makeIncident, makeService, makeTestQueryClient, renderWithProviders } from '../test-utils';
import { IncidentDetailPage } from './IncidentDetailPage';

function setup(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const client = makeFakeClient({
    getIncident: vi.fn().mockResolvedValue(makeIncident()),
    listServices: vi.fn().mockResolvedValue([makeService({ name: 'checkout' })]),
    listTimeline: vi.fn().mockResolvedValue([]),
    listEscalations: vi.fn().mockResolvedValue([]),
  });
  renderWithProviders(
    <Routes>
      <Route path="/incidents/:id" element={<IncidentDetailPage />} />
    </Routes>,
    { route: '/incidents/1', client, queryClient: makeTestQueryClient() },
  );
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('copy incident summary', () => {
  it('copies the summary and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setup(writeText);
    await userEvent.click(await screen.findByRole('button', { name: 'Copy summary' }));
    expect(writeText).toHaveBeenCalledWith(
      `[SEV2] Something broke\nStatus: triggered\nService: checkout\nStarted: 2026-01-01 10:00 UTC\nLink: ${window.location.origin}/incidents/1`,
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Copied');
  });

  it('reports a failed copy', async () => {
    setup(vi.fn().mockRejectedValue(new Error('denied')));
    await userEvent.click(await screen.findByRole('button', { name: 'Copy summary' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Copy failed');
  });

  it('is hidden while editing', async () => {
    setup(vi.fn());
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('button', { name: 'Copy summary' })).toBeNull();
  });
});
