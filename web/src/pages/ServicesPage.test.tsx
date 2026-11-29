import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeFakeClient, makeService, renderWithProviders } from '../test-utils';
import { ServicesPage } from './ServicesPage';

describe('ServicesPage', () => {
  it('shows loading, then rows', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })]),
    });
    renderWithProviders(<ServicesPage />, { client });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(await screen.findByText('db')).toBeInTheDocument();
    expect(screen.getByText('data')).toBeInTheDocument();
    expect(screen.getByText('platform')).toBeInTheDocument();
  });

  it('links each service name to its detail page', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data' })]),
    });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByRole('link', { name: 'db' })).toHaveAttribute('href', '/services/2');
  });

  it('shows the empty state', async () => {
    const client = makeFakeClient({ listServices: vi.fn().mockResolvedValue([]) });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByText('No services found.')).toBeInTheDocument();
  });

  it('shows the error state', async () => {
    const client = makeFakeClient({ listServices: vi.fn().mockRejectedValue(new Error('boom')) });
    renderWithProviders(<ServicesPage />, { client });
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });
});
