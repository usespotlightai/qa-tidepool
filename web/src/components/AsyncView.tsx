import type { ReactNode } from 'react';
import type { AsyncState } from '../useAsync';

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
