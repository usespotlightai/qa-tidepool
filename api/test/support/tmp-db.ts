import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

// Migration tests need a file DB because openDb() takes a path. Disk fsyncs are what make them slow
// when the machine is loaded, so keep the file on RAM-backed storage when there is some, and never
// build an old-schema fixture statement by statement on disk: build it in memory (buildOldDb).
const base = (): string => (existsSync('/dev/shm') ? '/dev/shm' : tmpdir());

export const tmpDbDir = (prefix = 'tidepool-'): string => mkdtempSync(join(base(), prefix));
export const tmpDbPath = (): string => join(tmpDbDir(), 'test.db');

// Builds the fixture in memory and writes the finished file once.
export const buildOldDb = (path: string, setup: (db: Database.Database) => void): void => {
  const mem = new Database(':memory:');
  setup(mem);
  writeFileSync(path, mem.serialize());
  mem.close();
};
