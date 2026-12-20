import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db, type IncidentRow } from '../src/db.js';
import { createApp } from '../src/app.js';
import { WATCHER_LIMIT, loadWatchers, replaceWatchers, watchersSchema } from '../src/incident-watchers.js';

let db: Db;
let id: number;
const at = new Date('2026-01-01T00:00:00Z');

beforeEach(async () => {
  db = openDb(':memory:');
  const app = createApp(db, { now: () => at });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const s = await post('/services', { name: 'checkout', owner_team: 'payments' });
  const serviceId = ((await s.json()) as { id: number }).id;
  const i = await post('/incidents', { service_id: serviceId, title: 'x', severity: 'SEV2', responder: 'sam' });
  id = ((await i.json()) as IncidentRow).id;
});

const emails = (n: number) => Array.from({ length: n }, (_, k) => `u${k}@example.com`);

describe('watchersSchema', () => {
  it('accepts exactly WATCHER_LIMIT watchers', () => {
    expect(watchersSchema.safeParse({ watchers: emails(WATCHER_LIMIT) }).success).toBe(true);
  });

  it('rejects more than WATCHER_LIMIT watchers', () => {
    expect(watchersSchema.safeParse({ watchers: emails(WATCHER_LIMIT + 1) }).success).toBe(false);
  });

  it('rejects an unknown key', () => {
    expect(watchersSchema.safeParse({ watchers: [], extra: 1 }).success).toBe(false);
  });
});

describe('replaceWatchers', () => {
  it('replaces the list so loadWatchers returns exactly the new watchers', () => {
    replaceWatchers(db, id, ['b@example.com', 'a@example.com'], at);
    expect(loadWatchers(db, id)).toEqual(['a@example.com', 'b@example.com']);
    const res = replaceWatchers(db, id, ['c@example.com', 'a@example.com'], at);
    expect(res).toMatchObject({ changed: true, added: ['c@example.com'], removed: ['b@example.com'] });
    expect(loadWatchers(db, id)).toEqual(['a@example.com', 'c@example.com']);
    replaceWatchers(db, id, [], at);
    expect(loadWatchers(db, id)).toEqual([]);
  });
});
