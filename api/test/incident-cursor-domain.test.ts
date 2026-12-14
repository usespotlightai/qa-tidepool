import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../src/domain/incident-cursor.js';

const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const encText = (s: string) => Buffer.from(s).toString('base64url');
const example = { created_at: '2026-06-15T10:00:00.000Z', id: 42 };

describe('encodeCursor / decodeCursor round trip', () => {
  it('round trips a fixed example', () => {
    expect(decodeCursor(encodeCursor(example))).toEqual(example);
  });
  it('round trips the largest safe id', () => {
    const row = { created_at: 'x', id: Number.MAX_SAFE_INTEGER };
    expect(decodeCursor(encodeCursor(row))).toEqual(row);
  });
  it('round trips unicode and quotes in created_at', () => {
    const row = { created_at: 'a"b\\c ☃ 😀', id: 1 };
    expect(decodeCursor(encodeCursor(row))).toEqual(row);
  });
  it('round trips any non-empty created_at and positive integer id', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (created_at, id) => {
        expect(decodeCursor(encodeCursor({ created_at, id }))).toEqual({ created_at, id });
      }),
    );
  });
});

describe('encodeCursor wire format', () => {
  it('is base64url without padding or + /', () => {
    expect(encodeCursor({ created_at: '???>>>~~~', id: 999999 })).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  it('encodes JSON {c, i}', () => {
    const json = Buffer.from(encodeCursor(example), 'base64url').toString('utf8');
    expect(JSON.parse(json)).toEqual({ c: example.created_at, i: example.id });
  });
});

describe('decodeCursor malformed input', () => {
  it.each([
    ['empty string', ''],
    ['punctuation', '!!!'],
    ['plain words', 'not-a-cursor'],
    ['base64url of non-JSON text', encText('hello world')],
    ['null', encText('null')],
    ['array', encText('[]')],
    ['string', encText('"str"')],
    ['number', encText('42')],
  ])('returns undefined for %s', (_name, raw) => {
    expect(decodeCursor(raw)).toBeUndefined();
  });
});

describe('decodeCursor truncated input', () => {
  const full = encodeCursor(example);
  it('never throws for any prefix', () => {
    for (let n = 0; n < full.length; n++) {
      expect(() => decodeCursor(full.slice(0, n))).not.toThrow();
    }
  });
  it('returns undefined when the closing brace is cut', () => {
    expect(decodeCursor(full.slice(0, -1))).toBeUndefined();
    expect(decodeCursor(full.slice(0, Math.floor(full.length / 2)))).toBeUndefined();
  });
  it('never decodes a prefix to the original cursor', () => {
    for (let n = 0; n < full.length; n++) {
      expect(decodeCursor(full.slice(0, n))).not.toEqual(example);
    }
  });
});

describe('decodeCursor wrong shape', () => {
  it.each([
    ['missing i', { c: 'x' }],
    ['missing c', { i: 1 }],
    ['empty c', { c: '', i: 1 }],
    ['zero id', { c: 'x', i: 0 }],
    ['negative id', { c: 'x', i: -3 }],
    ['fractional id', { c: 'x', i: 1.5 }],
    ['string id', { c: 'x', i: '7' }],
    ['numeric c', { c: 1, i: 1 }],
    ['null c', { c: null, i: 1 }],
  ])('returns undefined for %s', (_name, value) => {
    expect(decodeCursor(enc(value))).toBeUndefined();
  });
  it('returns undefined for an id that overflows to null in JSON', () => {
    expect(decodeCursor(encText('{"c":"x","i":1e400}'))).toBeUndefined();
  });
  it('drops unknown keys (zod strips them)', () => {
    expect(decodeCursor(enc({ c: 'x', i: 1, extra: true }))).toEqual({ created_at: 'x', id: 1 });
  });
});

describe('decodeCursor accepts well-formed edits', () => {
  // The cursor is unsigned base64url JSON, so these are accepted by design.
  // This is not tamper detection; signing would be a separate change.
  it('decodes an edited id and created_at', () => {
    const edited = enc({ c: '2000-01-01T00:00:00.000Z', i: 7 });
    expect(decodeCursor(edited)).toEqual({ created_at: '2000-01-01T00:00:00.000Z', id: 7 });
  });
  it('does not validate created_at as a timestamp', () => {
    expect(decodeCursor(enc({ c: 'not-a-date', i: 1 }))).toEqual({ created_at: 'not-a-date', id: 1 });
  });
});
