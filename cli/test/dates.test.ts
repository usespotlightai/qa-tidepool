import { describe, expect, it } from 'vitest';
import { parseOptionalWhen, parseWhen, resolveBound } from '../src/dates.js';
import { UsageError } from '../src/errors.js';

const USAGE = 'tide export --from <when> --to <when>';
const when = (v: string | undefined, edge: 'start' | 'end' = 'start') => parseWhen('from', v, edge, USAGE);

const BAD = [
  '2026-1-7',
  '20260107',
  'tomorrow',
  '2026-01-07T02:00:00',
  '2026-01-07 02:00:00Z',
  '2026-13-01',
  '2026-01-07T25:00:00Z',
  ' 2026-01-07',
  '2026-01-07 ',
];

describe('parseWhen', () => {
  it('turns a date into the start of the UTC day', () => {
    expect(when('2026-01-07', 'start')).toBe(Date.UTC(2026, 0, 7, 0, 0, 0, 0));
  });

  it('turns a date into the end of the UTC day', () => {
    expect(when('2026-01-07', 'end')).toBe(Date.UTC(2026, 0, 7, 23, 59, 59, 999));
  });

  it('spans a whole day between start and end', () => {
    expect(when('2026-01-07', 'end') - when('2026-01-07', 'start')).toBe(86_399_999);
  });

  it('accepts a leap day and rejects impossible days', () => {
    expect(when('2024-02-29')).toBe(Date.UTC(2024, 1, 29));
    expect(() => when('2026-02-29')).toThrow(UsageError);
    expect(() => when('2026-02-30')).toThrow(UsageError);
  });

  it('parses a Z date-time to the exact instant', () => {
    expect(when('2026-01-07T02:00:00Z')).toBe(Date.UTC(2026, 0, 7, 2));
  });

  it('accepts omitted and fractional seconds', () => {
    expect(when('2026-01-07T02:00Z')).toBe(Date.UTC(2026, 0, 7, 2));
    expect(when('2026-01-07T02:00:00.123Z')).toBe(Date.UTC(2026, 0, 7, 2, 0, 0, 123));
  });

  it('applies positive and negative offsets', () => {
    expect(when('2026-01-07T02:00:00+02:00')).toBe(Date.UTC(2026, 0, 7, 0));
    expect(when('2026-01-07T02:00:00+05:30')).toBe(Date.UTC(2026, 0, 6, 20, 30));
    expect(when('2026-01-07T02:00:00-08:00')).toBe(Date.UTC(2026, 0, 7, 10));
  });

  it('ignores the edge for date-times', () => {
    expect(when('2026-01-07T02:00:00Z', 'end')).toBe(when('2026-01-07T02:00:00Z', 'start'));
    expect(when('2026-01-07T02:00:00+02:00', 'end')).toBe(when('2026-01-07T02:00:00+02:00', 'start'));
  });

  it.each([undefined, ''])('rejects a missing value (%j) with the usage line', (v) => {
    const run = () => when(v);
    expect(run).toThrow(UsageError);
    expect(run).toThrow(/missing --from/);
    expect(run).toThrow(`usage: ${USAGE}`);
  });

  it.each(BAD)('rejects bad input %j and quotes it', (v) => {
    expect(() => when(v)).toThrow(UsageError);
    expect(() => when(v)).toThrow(/--from must be a date/);
    expect(() => when(v)).toThrow(`"${v}"`);
  });

  it('names the flag it was given', () => {
    expect(() => parseWhen('to', 'nope', 'end', USAGE)).toThrow(/--to must be a date/);
    expect(() => parseWhen('to', undefined, 'end', USAGE)).toThrow(/missing --to/);
  });
});

describe('parseOptionalWhen', () => {
  it('returns undefined when the flag is absent', () => {
    expect(parseOptionalWhen('since', undefined, 'start')).toBeUndefined();
  });

  it('rejects an empty value, unlike an absent one', () => {
    expect(() => parseOptionalWhen('since', '', 'start')).toThrow(UsageError);
    expect(() => parseOptionalWhen('since', '', 'start')).toThrow(/--since must be a date/);
  });

  it('parses dates by edge', () => {
    expect(parseOptionalWhen('since', '2026-01-07', 'start')).toBe(Date.UTC(2026, 0, 7));
    expect(parseOptionalWhen('until', '2026-01-07', 'end')).toBe(Date.UTC(2026, 0, 7, 23, 59, 59, 999));
  });

  it('parses date-times and offsets like parseWhen', () => {
    expect(parseOptionalWhen('since', '2026-01-07T02:00:00Z', 'start')).toBe(Date.UTC(2026, 0, 7, 2));
    expect(parseOptionalWhen('since', '2026-01-07T02:00:00-08:00', 'end')).toBe(Date.UTC(2026, 0, 7, 10));
  });

  it.each(BAD)('rejects bad input %j', (v) => {
    expect(() => parseOptionalWhen('since', v, 'start')).toThrow(UsageError);
  });
});

describe('resolveBound', () => {
  const now = Date.parse('2026-01-10T12:00:00Z');
  it('is undefined when absent', () => expect(resolveBound('since', undefined, 'start', now)).toBeUndefined());
  it('takes a duration before now', () => expect(resolveBound('since', '2h', 'start', now)).toBe(now - 7_200_000));
  it('takes a date at the edge', () => {
    expect(resolveBound('until', '2026-01-02', 'end', now)).toBe(Date.parse('2026-01-02T23:59:59.999Z'));
  });
  it.each(['0h', '2x', ''])('rejects %j naming the flag', (v) => {
    expect(() => resolveBound('until', v, 'end', now)).toThrow(/--until/);
  });
});
