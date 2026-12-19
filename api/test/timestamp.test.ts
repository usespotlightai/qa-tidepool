import { describe, expect, it } from 'vitest';
import { ISO_WITH_OFFSET, timestamp } from '../src/domain/timestamp.js';

const ok = (v: unknown) => timestamp('since').safeParse(v).success;
const INVALID = 'since must be an ISO-8601 timestamp with an offset';

describe('timestamp: accepted', () => {
  it.each([
    '2024-01-01T00:00:00Z',
    '2024-01-01T00:00:00+05:30',
    '2024-01-01T00:00:00-08:00',
    '2024-01-01T00:00:00.123Z',
    '2024-01-01T00:00:00.123456Z',
    '2024-01-01T00:00Z',
  ])('%s', (v) => {
    expect(ok(v)).toBe(true);
  });

  it('an offset and the equivalent Z denote the same instant', () => {
    expect(new Date('2024-01-01T05:30:00+05:30').getTime()).toBe(new Date('2024-01-01T00:00:00Z').getTime());
    expect(ok('2024-01-01T05:30:00+05:30')).toBe(true);
  });
});

describe('timestamp: missing offset', () => {
  it.each(['2024-01-01T00:00:00', '2024-01-01', '2024-01-01T00:00'])('rejects %s', (v) => {
    expect(ok(v)).toBe(false);
  });
});

describe('timestamp: bad offset format', () => {
  it.each(['2024-01-01T00:00:00+0530', '2024-01-01T00:00:00+05', '2024-01-01T00:00:00z', '2024-01-01 00:00:00Z'])(
    'rejects %s',
    (v) => {
      expect(ok(v)).toBe(false);
    },
  );
});

describe('timestamp: malformed strings', () => {
  it.each(['', 'yesterday', '1704067200'])('rejects %j', (v) => {
    expect(ok(v)).toBe(false);
  });
});

describe('timestamp: calendar and range errors', () => {
  it.each([
    '2024-13-01T00:00:00Z',
    '2024-01-32T00:00:00Z',
    '2024-01-01T00:60:00Z',
    '2024-01-01T25:00:00Z',
    '2024-01-01T00:00:00+25:00',
  ])('rejects %s even though the regex matches', (v) => {
    expect(ISO_WITH_OFFSET.test(v)).toBe(true);
    expect(ok(v)).toBe(false);
  });
});

describe('timestamp: pinned current behaviour', () => {
  // Current behaviour: V8 rolls Feb 30 over to Mar 1, so the validator accepts it.
  // Tightening this is a deliberate behaviour change and should update this test.
  it('accepts an impossible calendar date (Feb 30)', () => {
    expect(ok('2024-02-30T00:00:00Z')).toBe(true);
  });
  // Current behaviour: T24:00:00 is accepted.
  it('accepts hour 24', () => {
    expect(ok('2024-01-02T24:00:00Z')).toBe(true);
  });
});

describe('timestamp: messages', () => {
  it('non-string input', () => {
    const r = timestamp('since').safeParse(123);
    expect(r.success).toBe(false);
    expect(!r.success && r.error.issues[0]?.message).toBe('since must be a string');
  });
  it('undefined is required', () => {
    const r = timestamp('created_after').safeParse(undefined);
    expect(!r.success && r.error.issues[0]?.message).toBe('created_after is required');
  });
  it('invalid value uses the field name', () => {
    const r = timestamp('since').safeParse('nope');
    expect(!r.success && r.error.issues[0]?.message).toBe(INVALID);
  });
  it('.optional() accepts undefined', () => {
    expect(timestamp('since').optional().safeParse(undefined).success).toBe(true);
  });
});
