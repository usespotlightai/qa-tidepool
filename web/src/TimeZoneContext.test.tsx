import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { browserTimeZone } from './format';
import { TIME_ZONE_STORAGE_KEY, TimeZoneProvider, TimeZoneSelect } from './TimeZoneContext';

afterEach(() => window.localStorage.clear());

function renderSelect() {
  return render(
    <TimeZoneProvider>
      <TimeZoneSelect />
    </TimeZoneProvider>,
  );
}

describe('TimeZoneProvider', () => {
  it('defaults to the browser zone', () => {
    renderSelect();
    expect(screen.getByLabelText('Time zone')).toHaveValue(browserTimeZone());
  });

  it('persists a choice to localStorage and restores it', async () => {
    const { unmount } = renderSelect();
    await userEvent.selectOptions(screen.getByLabelText('Time zone'), 'Europe/Berlin');
    expect(window.localStorage.getItem(TIME_ZONE_STORAGE_KEY)).toBe('Europe/Berlin');
    unmount();
    renderSelect();
    expect(screen.getByLabelText('Time zone')).toHaveValue('Europe/Berlin');
  });

  it('falls back to the browser zone when the stored value is corrupt', () => {
    window.localStorage.setItem(TIME_ZONE_STORAGE_KEY, 'not/a-zone');
    renderSelect();
    expect(screen.getByLabelText('Time zone')).toHaveValue(browserTimeZone());
  });
});
