import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider, useApi } from './ApiContext';
import { makeFakeClient } from '../test-utils';

describe('useApi', () => {
  it('throws outside an ApiProvider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useApi())).toThrow('useApi must be used inside an ApiProvider');
    spy.mockRestore();
  });

  it('returns the provided client inside an ApiProvider', () => {
    const client = makeFakeClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ApiProvider client={client}>{children}</ApiProvider>
    );
    const { result } = renderHook(() => useApi(), { wrapper });
    expect(result.current).toBe(client);
  });
});
