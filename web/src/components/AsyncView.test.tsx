import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AsyncView, type AsyncState } from './AsyncView';
import { makeFakeClient, makeTestQueryClient } from '../test-utils';
import { ApiProvider } from '../api/ApiContext';

describe('AsyncView', () => {
  function renderComponent(state: AsyncState<unknown>) {
    const client = makeFakeClient();
    const queryClient = makeTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ApiProvider client={client}>
          <AsyncView state={state} isEmpty={() => false} emptyText="">
            {(data) => <div>{String(data)}</div>}
          </AsyncView>
        </ApiProvider>
      </QueryClientProvider>,
    );
  }

  it('shows an error state with retry function', () => {
    const retry = vi.fn();
    const state: AsyncState<string> = { status: 'error', error: 'boom', retry };
    renderComponent(state);
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('calls retry when button is clicked', async () => {
    const retry = vi.fn();
    const state: AsyncState<string> = { status: 'error', error: 'boom', retry };
    renderComponent(state);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalled();
  });

  it('shows no button when error state has no retry function', () => {
    const state: AsyncState<string> = { status: 'error', error: 'boom' };
    renderComponent(state);
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows loading state', () => {
    const state: AsyncState<string> = { status: 'loading' };
    renderComponent(state);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  });

  it('shows success content', () => {
    const state: AsyncState<string> = { status: 'success', data: 'hello' };
    renderComponent(state);
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  it('shows empty text when data is empty', () => {
    const state: AsyncState<string[]> = { status: 'success', data: [] };
    const client = makeFakeClient();
    const queryClient = makeTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ApiProvider client={client}>
          <AsyncView state={state} isEmpty={(data) => data.length === 0} emptyText="No items">
            {(data) => <div>{data.length}</div>}
          </AsyncView>
        </ApiProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('No items')).toBeInTheDocument();
  });
});
