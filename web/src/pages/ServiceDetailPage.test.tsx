import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { ApiError, type ApiClient } from '../api/client';
import { makeFakeClient, makeOnCall, makeRotation, makeService } from '../test-utils';
import { ServiceDetailPage } from './ServiceDetailPage';

function setup(overrides: Partial<ApiClient> = {}, route = '/services/1') {
  const client = makeFakeClient({ getService: vi.fn().mockResolvedValue(makeService({ priority: 2 })),
    getServiceRotation: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation for service')),
    getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(404, 'no rotation for service')),
    ...overrides });
  render(
    <ApiProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/services/:id" element={<ServiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>,
  );
  return client;
}

describe('ServiceDetailPage', () => {
  it('shows loading first', () => {
    setup({ getService: vi.fn().mockReturnValue(new Promise(() => {})) });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('renders name, owner team and priority', async () => {
    const client = setup();
    expect(await screen.findByRole('heading', { name: 'api' })).toBeInTheDocument();
    expect(screen.getByText('platform')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(client.getService).toHaveBeenCalledWith(1);
  });

  it('shows not-found on a 404', async () => {
    setup({ getService: vi.fn().mockRejectedValue(new ApiError(404, 'nope')) }, '/services/9');
    expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to services' })).toHaveAttribute('href', '/services');
  });

  it('shows not-found for a non-numeric id without calling the API', async () => {
    const client = setup({}, '/services/abc');
    expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
    expect(client.getService).not.toHaveBeenCalled();
  });

  it('shows an alert on other errors', async () => {
    setup({ getService: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  describe('on-call section', () => {
    it('shows who is on call and marks the current person in the rotation', async () => {
      const client = setup({
        getServiceRotation: vi.fn().mockResolvedValue(makeRotation()),
        getServiceOnCall: vi.fn().mockResolvedValue(makeOnCall()),
      });
      expect(await screen.findByRole('heading', { name: 'On call now' })).toBeInTheDocument();
      const now = screen.getByRole('heading', { name: 'On call now' }).parentElement as HTMLElement;
      expect(now).toHaveTextContent('Grace');
      expect(now).toHaveTextContent('grace@example.com');
      expect(now).toHaveTextContent('Shift: 2026-11-23 to 2026-11-30, handover at 00:00 UTC');
      const items = within(screen.getByRole('list')).getAllByRole('listitem');
      expect(items.map((li) => li.textContent)).toEqual([
        'Ada, ada@example.com',
        'Grace, grace@example.com (on call)',
        'Linus, linus@example.com',
      ]);
      expect(items.filter((li) => li.getAttribute('aria-current') === 'true')).toEqual([items[1]]);
      expect(screen.getByText('Handover every Monday, 00:00 UTC')).toBeInTheDocument();
      expect(client.getServiceRotation).toHaveBeenCalledWith(1);
      expect(client.getServiceOnCall).toHaveBeenCalledWith(1);
    });

    it('shows an empty state when there is no rotation', async () => {
      const client = setup();
      expect(await screen.findByText('No on-call rotation set')).toBeInTheDocument();
      expect(client.getServiceOnCall).not.toHaveBeenCalled();
    });

    it('shows the start date when the rotation has not started', async () => {
      setup({
        getServiceRotation: vi.fn().mockResolvedValue(makeRotation({ start_date: '2026-12-01' })),
        getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(404, 'rotation has not started')),
      });
      expect(await screen.findByText('Rotation starts on 2026-12-01')).toBeInTheDocument();
      expect(screen.getAllByRole('listitem')).toHaveLength(3);
      expect(screen.queryByText(/\(on call\)/)).not.toBeInTheDocument();
    });

    it('shows loading inside the section while the heading is visible', async () => {
      setup({ getServiceRotation: vi.fn().mockReturnValue(new Promise(() => {})) });
      expect(await screen.findByRole('heading', { name: 'On-call' })).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Loading');
    });

    it.each([
      ['rotation', { getServiceRotation: vi.fn().mockRejectedValue(new Error('boom')) }],
      [
        'on-call',
        {
          getServiceRotation: vi.fn().mockResolvedValue(makeRotation()),
          getServiceOnCall: vi.fn().mockRejectedValue(new ApiError(500, 'server down')),
        },
      ],
    ])('shows an alert but keeps the page when the %s call fails', async (_name, overrides) => {
      setup(overrides);
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'api' })).toBeInTheDocument();
      expect(screen.getByText('platform')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
    });
  });
});
