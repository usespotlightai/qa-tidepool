import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';
import { loadTags, patchTags, replaceTags, TAG_LIMIT } from '../src/incident-tags.js';

const at = new Date('2026-01-01T00:00:00Z');

let db: Db;
let id: number;

const notes = (): string[] =>
  (
    db.prepare("SELECT body FROM incident_timeline WHERE incident_id = ? AND body LIKE 'tags:%' ORDER BY id").all(id) as {
      body: string;
    }[]
  ).map((r) => r.body);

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

describe('patchTags', () => {
  it('adds new tags, keeping existing ones, sorted', () => {
    replaceTags(db, id, ['b'], at);
    const res = patchTags(db, id, ['c', 'a'], [], at);
    expect(res).toEqual({ over: false, changed: true, tags: ['a', 'b', 'c'] });
    expect(loadTags(db, id)).toEqual(['a', 'b', 'c']);
    expect(notes()).toEqual(['tags: b', 'tags: a, b, c']);
  });

  it('removes the listed tags, keeping the rest', () => {
    replaceTags(db, id, ['a', 'b', 'c'], at);
    const res = patchTags(db, id, [], ['a', 'c'], at);
    expect(res).toEqual({ over: false, changed: true, tags: ['b'] });
    expect(loadTags(db, id)).toEqual(['b']);
  });

  it('adds and removes in one call', () => {
    replaceTags(db, id, ['a', 'b'], at);
    expect(patchTags(db, id, ['c'], ['a'], at)).toEqual({ over: false, changed: true, tags: ['b', 'c'] });
  });

  it('ignores removing a tag the incident lacks, writing nothing', () => {
    replaceTags(db, id, ['a'], at);
    const res = patchTags(db, id, [], ['z'], at);
    expect(res).toEqual({ over: false, changed: false, tags: ['a'] });
    expect(loadTags(db, id)).toEqual(['a']);
    expect(notes()).toEqual(['tags: a']);
  });

  it('refuses to go over TAG_LIMIT and writes nothing', () => {
    const full = Array.from({ length: TAG_LIMIT }, (_, n) => `t${n}`);
    replaceTags(db, id, full, at);
    expect(patchTags(db, id, ['extra'], [], at)).toEqual({ over: true });
    expect(loadTags(db, id)).toEqual([...full].sort());
    expect(notes()).toHaveLength(1);
  });

  it('allows exactly TAG_LIMIT, including when a removal makes room', () => {
    const full = Array.from({ length: TAG_LIMIT }, (_, n) => `t${n}`);
    replaceTags(db, id, full.slice(1), at);
    expect(patchTags(db, id, ['t0'], [], at)).toMatchObject({ over: false, changed: true });
    expect(patchTags(db, id, ['extra'], ['t0'], at)).toMatchObject({ over: false, changed: true });
    expect(loadTags(db, id)).toHaveLength(TAG_LIMIT);
  });
});
