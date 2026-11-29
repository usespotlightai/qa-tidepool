import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../api/ApiContext';
import { ApiError, type ApiClient } from '../api/client';
import { makeFakeClient, makeService } from '../test-utils';
import { ServiceDetailPage } from './ServiceDetailPage';

function setup(overrides: Partial<ApiClient> = {}, route = '/services/1') {
  const client = makeFakeClient({ getService: vi.fn().mockResolvedValue(makeService({ priority: 2 })), ...overrides });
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
});
