import { QueryClient } from '@tanstack/react-query';

/** Defaults keep today's behaviour: fetch on mount, no retries, no refetch on window focus. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 0 } },
  });
}
