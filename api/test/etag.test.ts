import { describe, expect, it } from 'vitest';
import { etagMatches, weakEtag } from '../src/etag.js';

describe('weakEtag', () => {
  it('generates a weak ETag with correct format', () => {
    const tag = weakEtag('test');
    expect(tag).toMatch(/^W\/"[0-9a-f]{32}"$/);
  });

  it('is deterministic for the same body', () => {
    const body = 'consistent-body';
    expect(weakEtag(body)).toBe(weakEtag(body));
  });

  it('differs for different bodies', () => {
    expect(weakEtag('body1')).not.toBe(weakEtag('body2'));
  });

  it('works for empty string', () => {
    const tag = weakEtag('');
    expect(tag).toMatch(/^W\/"[0-9a-f]{32}"$/);
  });

  it('round trip matches with etagMatches', () => {
    const body = 'test-body';
    expect(etagMatches(weakEtag(body), weakEtag(body))).toBe(true);
  });
});

describe('etagMatches', () => {
  describe('undefined header', () => {
    it('returns false', () => {
      expect(etagMatches(undefined, 'W/"x"')).toBe(false);
    });
  });

  describe('star matching', () => {
    it('matches * alone', () => {
      expect(etagMatches('*', 'W/"x"')).toBe(true);
    });

    it('matches * in a list', () => {
      expect(etagMatches('"a", *, "b"', 'W/"x"')).toBe(true);
    });

    it('matches * with whitespace', () => {
      expect(etagMatches(' * ', 'W/"x"')).toBe(true);
    });
  });

  describe('exact weak tag matching', () => {
    it('matches identical weak tags', () => {
      expect(etagMatches('W/"abc123"', 'W/"abc123"')).toBe(true);
    });

    it('does not match differing weak tags', () => {
      expect(etagMatches('W/"abc123"', 'W/"def456"')).toBe(false);
    });
  });

  describe('weak vs strong comparison', () => {
    it('matches strong header against weak etag', () => {
      expect(etagMatches('"x"', 'W/"x"')).toBe(true);
    });

    it('matches weak header against strong etag', () => {
      expect(etagMatches('W/"x"', '"x"')).toBe(true);
    });

    it('does not match different weak tags', () => {
      expect(etagMatches('W/"x"', 'W/"y"')).toBe(false);
    });
  });

  describe('comma-separated lists', () => {
    it('matches when any entry equals the etag', () => {
      expect(etagMatches('"a", W/"b", "c"', 'W/"b"')).toBe(true);
    });

    it('does not match when no entry equals the etag', () => {
      expect(etagMatches('"a", "b", "c"', 'W/"x"')).toBe(false);
    });

    it('handles no spaces after comma', () => {
      expect(etagMatches('"a","b","c"', '"b"')).toBe(true);
    });

    it('handles tabs in spacing', () => {
      expect(etagMatches('"a",\t"b",\t"c"', '"b"')).toBe(true);
    });

    it('handles padding spaces', () => {
      expect(etagMatches('  "a"  ,  "b"  ,  "c"  ', '"b"')).toBe(true);
    });
  });

  describe('empty entries', () => {
    it('returns false for empty string header', () => {
      expect(etagMatches('', 'W/"x"')).toBe(false);
    });

    it('returns false for single comma', () => {
      expect(etagMatches(',', 'W/"x"')).toBe(false);
    });

    it('skips empty entries in list', () => {
      expect(etagMatches('"a",,"b"', '"b"')).toBe(true);
    });

    it('returns false for whitespace-only comma', () => {
      expect(etagMatches(' , ', 'W/"x"')).toBe(false);
    });

    it('does not match empty-string etag against empty entry', () => {
      expect(etagMatches(',', '')).toBe(false);
    });
  });

  describe('case-sensitive weak prefix handling', () => {
    it('treats lowercase w/ as strong tag', () => {
      expect(etagMatches('w/"x"', 'W/"x"')).toBe(false);
    });
  });

  describe('mixed scenarios', () => {
    it('handles list with weak and strong tags', () => {
      const body = 'test-data';
      const tag = weakEtag(body);
      expect(etagMatches(`"other", ${tag}, "another"`, tag)).toBe(true);
    });

    it('round trip through weakEtag', () => {
      const body = 'example-body';
      const tag = weakEtag(body);
      expect(etagMatches(tag, tag)).toBe(true);
    });
  });
});
