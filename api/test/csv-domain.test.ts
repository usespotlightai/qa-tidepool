import { describe, expect, it } from 'vitest';
import { escapeCell, toCsv } from '../src/domain/csv.js';

const t = { text: true };
const n = { text: false };

describe('escapeCell', () => {
  it('leaves plain values alone and maps null to empty', () => {
    expect(escapeCell('plain', t)).toBe('plain');
    expect(escapeCell(null, t)).toBe('');
    expect(escapeCell('', t)).toBe('');
  });
  it('quotes commas, quotes, LF and CR and doubles quotes', () => {
    expect(escapeCell('a,b', n)).toBe('"a,b"');
    expect(escapeCell('say "hi"', n)).toBe('"say ""hi"""');
    expect(escapeCell('a\nb', n)).toBe('"a\nb"');
    expect(escapeCell('a\rb', n)).toBe('"a\rb"');
  });
  it.each(['=', '+', '-', '@', '\t', '\r'])('prefixes a text cell starting with %j', (ch) => {
    const out = escapeCell(`${ch}x`, t);
    expect(out.replace(/^"|"$/g, '').startsWith(`'${ch}x`)).toBe(true);
  });
  it('guards before quoting', () => {
    expect(escapeCell('=1,2', t)).toBe('"\'=1,2"');
    expect(escapeCell('\rx', t)).toBe('"\'\rx"');
  });
  it('does not guard non-text columns or a mid-string trigger', () => {
    expect(escapeCell('-5', n)).toBe('-5');
    expect(escapeCell('a=b', t)).toBe('a=b');
  });
});

describe('toCsv', () => {
  it('ends every line with CRLF', () => {
    expect(toCsv(['a', 'b'], [['1', null], ['x,y', '=z']], new Set([1]))).toBe('a,b\r\n1,\r\n"x,y",\'=z\r\n');
  });
  it('returns only the header for no rows', () => {
    expect(toCsv(['a', 'b'], [], new Set())).toBe('a,b\r\n');
  });
});
