import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';

export type AsyncState<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: string };

/** Maps a query result onto the three states the UI renders. */
export function toAsyncState<T>(query: UseQueryResult<T>): AsyncState<T> {
  if (query.status === 'pending') return { status: 'loading' };
  // A failed background refetch keeps the data; only show the error when there is nothing to show.
  if (query.status === 'error' && query.data === undefined) {
    const err: unknown = query.error;
    return { status: 'error', error: err instanceof Error ? err.message : String(err) };
  }
  return { status: 'success', data: query.data as T };
}

interface Props<T> {
  state: AsyncState<T>;
  isEmpty: (data: T) => boolean;
  emptyText: string;
  children: (data: T) => ReactNode;
}

export function AsyncView<T>({ state, isEmpty, emptyText, children }: Props<T>) {
  if (state.status === 'loading') return <p role="status">Loading…</p>;
  if (state.status === 'error') return <p role="alert">{state.error}</p>;
  if (isEmpty(state.data)) return <p>{emptyText}</p>;
  return <>{children(state.data)}</>;
}
