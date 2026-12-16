import { describe, expect, it, vitest } from 'vitest';
import { toAsyncState } from '../components/AsyncView';
import { queryKeys } from './queryKeys';

describe('queryKeys', () => {
  it('is stable for equal filters and distinct for different ones', () => {
    expect(queryKeys.incidents.list({ status: 'resolved' })).toEqual(queryKeys.incidents.list({ status: 'resolved' }));
    expect(queryKeys.incidents.list({ status: 'resolved' })).not.toEqual(queryKeys.incidents.list({ owner: 'a@example.com' }));
    expect(queryKeys.incidents.detail(1)).not.toEqual(queryKeys.incidents.detail(2));
  });

  it('keeps the default services list key and separates the archived one', () => {
    expect(queryKeys.services.list()).toEqual(['services', 'list']);
    expect(queryKeys.services.list({ archived: false })).toEqual(['services', 'list']);
    expect(queryKeys.services.list({ archived: true })).toEqual(['services', 'list', { archived: true }]);
    expect(queryKeys.services.lists()).toEqual(['services', 'list']);
    expect(queryKeys.services.list({ q: '' })).toEqual(['services', 'list']);
    expect(queryKeys.services.list({ q: 'pay' })).toEqual(['services', 'list', { q: 'pay' }]);
    expect(queryKeys.services.list({ archived: true, q: 'pay' })).toEqual(['services', 'list', { archived: true, q: 'pay' }]);
  });

  it('separates channel lists by team and kind', () => {
    expect(queryKeys.channels.list('platform', {})).toEqual(['channels', 'list', 'platform', {}]);
    expect(queryKeys.channels.list('platform', { kind: 'slack' })).not.toEqual(queryKeys.channels.list('platform', { kind: 'email' }));
    expect(queryKeys.channels.list('platform', { kind: 'slack' })[0]).toBe(queryKeys.channels.all[0]);
  });

  it('nests list and detail keys under the resource key', () => {
    expect(queryKeys.incidents.list({})[0]).toBe(queryKeys.incidents.all[0]);
    expect(queryKeys.incidents.detail(3)[0]).toBe(queryKeys.incidents.all[0]);
  });

  it('separates SLO list by team', () => {
    expect(queryKeys.slo.list('')).toEqual(['slo', 'list', '']);
    expect(queryKeys.slo.list('platform')).toEqual(['slo', 'list', 'platform']);
    expect(queryKeys.slo.list('platform')).not.toEqual(queryKeys.slo.list('backend'));
    expect(queryKeys.slo.list('platform')[0]).toBe(queryKeys.slo.all[0]);
  });
});

describe('toAsyncState', () => {
  const base = { data: undefined, error: null };
  it('maps pending, error and success', () => {
    expect(toAsyncState({ ...base, status: 'pending' } as Parameters<typeof toAsyncState>[0])).toEqual({ status: 'loading' });
    expect(toAsyncState({ ...base, status: 'error', error: new Error('boom') } as Parameters<typeof toAsyncState>[0])).toEqual({
      status: 'error',
      error: 'boom',
      retry: expect.any(Function),
    });
    expect(toAsyncState({ ...base, status: 'success', data: [] } as Parameters<typeof toAsyncState>[0])).toEqual({ status: 'success', data: [] });
  });
  it('keeps data when a background refetch failed', () => {
    const q = { status: 'error', data: [1], error: new Error('boom') } as unknown as Parameters<typeof toAsyncState>[0];
    expect(toAsyncState(q)).toEqual({ status: 'success', data: [1] });
  });
  it('calls refetch when retry is invoked', () => {
    const refetch = vitest.fn();
    const q = { data: undefined, status: 'error', error: new Error('boom'), refetch } as unknown as Parameters<typeof toAsyncState>[0];
    const state = toAsyncState(q);
    expect(state.status).toBe('error');
    if (state.status === 'error') {
      expect(state.retry).toBeDefined();
      state.retry?.();
      expect(refetch).toHaveBeenCalled();
    }
  });
});
