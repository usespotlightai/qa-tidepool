import { describe, expect, it } from 'vitest';
import { parsePort } from '../src/port.js';

describe('parsePort', () => {
  it('defaults to 3000 when unset', () => {
    expect(parsePort(undefined)).toBe(3000);
  });

  it.each([['1', 1], ['3000', 3000], ['65535', 65535]])('accepts %s', (raw, expected) => {
    expect(parsePort(raw)).toBe(expected);
  });

  it.each(['abc', '70000', '65536', '0', '-1', '3.5', '', ' 80', '80abc', '1e3', 'NaN'])('rejects %j', (raw) => {
    expect(() => parsePort(raw)).toThrow(/PORT.*1 to 65535/);
  });
});
