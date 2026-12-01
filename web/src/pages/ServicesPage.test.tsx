import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeFakeClient, makeService, renderWithProviders } from '../test-utils';
import { ServicesPage } from './ServicesPage';

describe('ServicesPage', () => {
  it('shows loading, then rows', async () => {
    const client = makeFakeClient({
      listServices: vi.fn().mockResolvedValue([makeService(), makeService({ id: 2, name: 'db', owner_team: 'data', priority: 5 })]),
    });
    renderWithProviders(<ServicesPage />, { client });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(await screen.findByText('db')).toBeInTheDocument();
    expect(screen.getByText('data')).toBeInTheDocument();
    expect(screen.getByText('platform')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Priority' })).toBeInTheDocument();
    const apiRow = screen.getByText('api').closest('tr') as HTMLElement;
    const dbRow = screen.getByText('db').closest('tr') as HTMLElement;
    expect(within(apiRow).getByText('3')).toBeInTheDocument();
    expect(within(dbRow).getByText('5')).toBeInTheDocument();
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
