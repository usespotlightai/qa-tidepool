import { describe, expect, it } from 'vitest';
import { formatDuration, parseDuration } from '../src/duration.js';

// Note: this is the milliseconds-based formatDuration, not the seconds-based one in format.ts.
describe('parseDuration', () => {
  it.each([
    ['500ms', 500],
    ['30s', 30_000],
    ['2m', 120_000],
  ])('parses unit %s', (raw, ms) => {
    expect(parseDuration(raw)).toBe(ms);
  });

  it.each([
    ['30', 30_000],
    ['1', 1000],
  ])('treats bare %s as seconds', (raw, ms) => {
    expect(parseDuration(raw)).toBe(ms);
  });

  it.each([
    ['1.5s', 1500],
    ['0.5', 500],
    ['.5s', 500],
    ['1.5m', 90_000],
    ['2.5ms', 3],
    ['0.4ms', 0],
  ])('parses decimal %s', (raw, ms) => {
    expect(parseDuration(raw)).toBe(ms);
  });

  // main.ts uses 0 to disable the timeout, so it must stay 0 and never become undefined.
  it.each(['0', '0s', '0ms', '0m'])('parses zero %s as 0', (raw) => {
    expect(parseDuration(raw)).toBe(0);
  });

  it('trims surrounding whitespace', () => {
    expect(parseDuration(' 30s ')).toBe(30_000);
  });

  it.each(['', '   '])('returns undefined for blank %j', (raw) => {
    expect(parseDuration(raw)).toBeUndefined();
  });

  it.each(['-1', '-5s', '-0'])('returns undefined for negative %s', (raw) => {
    expect(parseDuration(raw)).toBeUndefined();
  });

  it.each(['5h', '5x', '5sec', 'ms', 's'])('returns undefined for bad unit %s', (raw) => {
    expect(parseDuration(raw)).toBeUndefined();
  });

  it.each(['5 s', '30S', '1e3', '5.', '1.2.3', 'abc'])('returns undefined for bad shape %s', (raw) => {
    expect(parseDuration(raw)).toBeUndefined();
  });
});

describe('formatDuration (ms)', () => {
  it.each([
    [0, '0s'],
    [1000, '1s'],
    [30_000, '30s'],
    [120_000, '120s'],
    [500, '500ms'],
    [1500, '1500ms'],
    [1, '1ms'],
  ])('formats %d as %s', (ms, out) => {
    expect(formatDuration(ms)).toBe(out);
  });

  it.each([0, 1, 500, 999, 1000, 1500, 30_000, 120_000])('round-trips %d', (ms) => {
    expect(parseDuration(formatDuration(ms))).toBe(ms);
  });

  it('formats a parsed minute value in seconds', () => {
    expect(formatDuration(parseDuration('2m')!)).toBe('120s');
  });
});
