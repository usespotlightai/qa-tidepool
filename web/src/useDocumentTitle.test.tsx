import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useDocumentTitle } from './useDocumentTitle';

describe('useDocumentTitle', () => {
  it('sets the title with the app suffix', () => {
    renderHook(() => useDocumentTitle('Incident #42'));
    expect(document.title).toBe('Incident #42 · Tidepool');
  });

  it('updates when the title changes', () => {
    const { rerender } = renderHook(({ t }: { t: string }) => useDocumentTitle(t), { initialProps: { t: 'Service' } });
    expect(document.title).toBe('Service · Tidepool');
    rerender({ t: 'api' });
    expect(document.title).toBe('api · Tidepool');
  });

  it('falls back to the app name when undefined', () => {
    renderHook(() => useDocumentTitle(undefined));
    expect(document.title).toBe('Tidepool');
  });
});
