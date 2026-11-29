import { describe, expect, it } from 'vitest';
import { currentServiceOnCall, type ServiceRotation } from '../src/domain/service-oncall.js';

const ppl = (...n: string[]) => n.map((x) => ({ name: x, email: `${x}@x.io` }));
const at = (s: string) => new Date(s);
// 2025-01-06 is a Monday.
const mon: ServiceRotation = { people: ppl('a', 'b', 'c'), handover_weekday: 1, start_date: '2025-01-06' };

describe('currentServiceOnCall', () => {
  it('returns the first person in the first shift', () => {
    expect(currentServiceOnCall(mon, at('2025-01-06T00:00:00Z'))).toEqual({
      person: { name: 'a', email: 'a@x.io' },
      shift_start: '2025-01-06',
      shift_end: '2025-01-13',
    });
  });

  it('hands over exactly at 00:00 UTC', () => {
    expect(currentServiceOnCall(mon, at('2025-01-12T23:59:59.999Z'))?.person.name).toBe('a');
    const r = currentServiceOnCall(mon, at('2025-01-13T00:00:00.000Z'));
    expect(r?.person.name).toBe('b');
    expect(r?.shift_start).toBe('2025-01-13');
  });

  it('wraps around', () => {
    expect(currentServiceOnCall(mon, at('2025-01-27T12:00:00Z'))?.person.name).toBe('a');
    expect(currentServiceOnCall(mon, at('2025-02-03T12:00:00Z'))?.person.name).toBe('b');
  });

  it('handles a single person', () => {
    const r = { ...mon, people: ppl('solo') };
    expect(currentServiceOnCall(r, at('2025-03-20T00:00:00Z'))?.person.name).toBe('solo');
  });

  it('starts on the previous handover weekday when start_date is not on it', () => {
    // 2025-01-09 is Thursday; Monday on/before is 2025-01-06.
    const r = { ...mon, start_date: '2025-01-09' };
    expect(currentServiceOnCall(r, at('2025-01-06T00:00:00Z'))).toMatchObject({
      person: { name: 'a' },
      shift_start: '2025-01-06',
      shift_end: '2025-01-13',
    });
    expect(currentServiceOnCall(r, at('2025-01-05T23:59:59.999Z'))).toBeNull();
  });

  it('returns null before start and for an empty list', () => {
    expect(currentServiceOnCall(mon, at('2025-01-05T23:59:59.999Z'))).toBeNull();
    expect(currentServiceOnCall({ ...mon, people: [] }, at('2025-02-01T00:00:00Z'))).toBeNull();
  });

  it('crosses month and year boundaries', () => {
    // Monday 2024-12-30 start.
    const r = { ...mon, start_date: '2024-12-30' };
    expect(currentServiceOnCall(r, at('2025-01-02T00:00:00Z'))).toMatchObject({
      shift_start: '2024-12-30',
      shift_end: '2025-01-06',
    });
  });

  it('crosses a leap-year February', () => {
    // Monday 2024-02-26; shift ends 2024-03-04 (Feb has 29 days).
    const r = { ...mon, start_date: '2024-02-26' };
    expect(currentServiceOnCall(r, at('2024-02-29T00:00:00Z'))).toMatchObject({
      shift_start: '2024-02-26',
      shift_end: '2024-03-04',
    });
  });

  it.each([0, 1, 2, 3, 4, 5, 6])('aligns shifts to weekday %i', (wd) => {
    const r = { ...mon, handover_weekday: wd, start_date: '2025-01-08' };
    const res = currentServiceOnCall(r, at('2025-03-15T10:00:00Z'));
    expect(res).not.toBeNull();
    const s = new Date(`${res?.shift_start}T00:00:00Z`);
    const e = new Date(`${res?.shift_end}T00:00:00Z`);
    expect(s.getUTCDay()).toBe(wd);
    expect(e.getTime() - s.getTime()).toBe(7 * 86400000);
  });
});
