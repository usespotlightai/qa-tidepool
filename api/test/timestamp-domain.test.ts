import { describe, expect, it } from 'vitest';
import { timestamp } from '../src/domain/timestamp.js';

const schema = timestamp('from');

describe('timestamp', () => {
  it.each([
    '2026-06-15T10:00Z',
    '2026-06-15T10:00:30Z',
    '2026-06-15T10:00:30.123Z',
    '2026-06-15T10:00+02:00',
    '2026-06-15T10:00:30-05:30',
    '2026-06-15T10:00:30.5+00:00',
  ])('accepts %s', (v) => {
    expect(schema.safeParse(v).success).toBe(true);
  });

  it.each(['2026-06-15T10:00', '2026-06-15T10:00:30', '2026-13-45T00:00Z'])('rejects %s', (v) => {
    const r = schema.safeParse(v);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toBe('from must be an ISO-8601 timestamp with an offset');
  });

  it.each([123, null, {}, true])('rejects non-string %j naming the field', (v) => {
    const r = schema.safeParse(v);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toBe('from must be a string');
  });

  it('names the field when missing', () => {
    const r = timestamp('since').safeParse(undefined);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toBe('since is required');
  });
});
