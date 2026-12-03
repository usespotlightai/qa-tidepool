import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { browserTimeZone, isValidTimeZone, resolveTimeZone } from './format';

export const TIME_ZONE_STORAGE_KEY = 'tidepool.tz';

interface TimeZoneValue {
  tz: string;
  setTz: (tz: string) => void;
}

const TimeZoneContext = createContext<TimeZoneValue>({ tz: browserTimeZone(), setTz: () => {} });

function readStored(): string | null {
  try {
    return window.localStorage.getItem(TIME_ZONE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function TimeZoneProvider({ children }: { children: ReactNode }) {
  const [tz, setZone] = useState(() => resolveTimeZone(readStored()));
  const setTz = useCallback((next: string) => {
    if (!isValidTimeZone(next)) return;
    setZone(next);
    try {
      window.localStorage.setItem(TIME_ZONE_STORAGE_KEY, next);
    } catch {
      // Storage unavailable: the choice lasts for this page view only.
    }
  }, []);
  const value = useMemo(() => ({ tz, setTz }), [tz, setTz]);
  return <TimeZoneContext.Provider value={value}>{children}</TimeZoneContext.Provider>;
}

export function useTimeZone(): TimeZoneValue {
  return useContext(TimeZoneContext);
}

export function TimeZoneSelect() {
  const { tz, setTz } = useTimeZone();
  const zones = useMemo(() => {
    const browser = browserTimeZone();
    // Europe/* plus UTC keeps the list short (the full IANA list makes the page slow to scan); the
    // browser's zone and the current choice are always present.
    const rest = [...Intl.supportedValuesOf('timeZone').filter((z) => z.startsWith('Europe/')), 'UTC'];
    return [...new Set([browser, tz, ...rest])];
  }, [tz]);
  return (
    <select aria-label="Time zone" value={tz} onChange={(e) => setTz(e.target.value)}>
      {zones.map((z) => (
        <option key={z} value={z}>
          {z}
        </option>
      ))}
    </select>
  );
}
