import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Migration tests that build old-schema DBs on disk get slow when the machine is loaded, and the
// fix is not a longer timeout: use test/support/tmp-db.ts (in-memory build, RAM-backed file).
const dir = import.meta.dirname;
const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts') && f !== 'no-slow-fixtures.test.ts');
const read = (f: string): string => readFileSync(join(dir, f), 'utf8');

describe('test fixtures stay fast', () => {
  it('no test file raises its own timeout', () => {
    const offenders = files.filter((f) => /^\s*\}\s*,\s*[\w.]*(?:\d[\d_]{3,}|TIMEOUT)\s*\);/m.test(read(f)) || /\btimeout\s*:\s*\d/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it('file DBs come from test/support/tmp-db.ts, not a bare tmpdir()', () => {
    const offenders = files.filter((f) => /\btmpdir\s*\(/.test(read(f)) && /better-sqlite3|openDb/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});
