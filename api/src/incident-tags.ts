import { z } from 'zod';
import type { Db } from './db.js';
import { addTimelineEntry } from './timeline.js';

export const TAG_LIMIT = 10;

// Trim, then validate. Uppercase is rejected, not lower-cased. The limit counts the set after duplicates collapse.
export const tagSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9:_-]+$/);

export const tagListSchema = z
  .array(tagSchema)
  .transform((tags) => [...new Set(tags)].sort())
  .refine((tags) => tags.length <= TAG_LIMIT, { message: `at most ${TAG_LIMIT} tags` });

export const tagsSchema = z.strictObject({ tags: tagListSchema });

// Delta body for PATCH: each list is deduplicated; at least one tag overall, and no tag in both lists.
export const tagsDeltaSchema = z
  .strictObject({
    add: z.array(tagSchema).transform((tags) => [...new Set(tags)]).optional(),
    remove: z.array(tagSchema).transform((tags) => [...new Set(tags)]).optional(),
  })
  .refine((d) => (d.add?.length ?? 0) + (d.remove?.length ?? 0) > 0, { message: 'add or remove must name a tag' })
  .refine((d) => !(d.add ?? []).some((t) => (d.remove ?? []).includes(t)), {
    message: 'a tag must not be in both add and remove',
  });

export function loadTags(db: Db, incidentId: number): string[] {
  return (
    db
      .prepare('SELECT tag FROM incident_tags WHERE incident_id = ? ORDER BY tag')
      .all(incidentId) as { tag: string }[]
  ).map((r) => r.tag);
}

/** One query for many incidents; each list is sorted. Incidents without tags are absent. */
export function loadTagsFor(db: Db, ids: number[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  if (ids.length === 0) return out;
  const marks = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT incident_id, tag FROM incident_tags WHERE incident_id IN (${marks}) ORDER BY tag`)
    .all(...ids) as { incident_id: number; tag: string }[];
  for (const r of rows) {
    const list = out.get(r.incident_id) ?? [];
    list.push(r.tag);
    out.set(r.incident_id, list);
  }
  return out;
}

/** Replaces the set. `tags` must be deduplicated. Writes nothing when the set is unchanged. */
export function replaceTags(
  db: Db,
  incidentId: number,
  tags: string[],
  at: Date,
): { changed: boolean; tags: string[] } {
  const next = [...new Set(tags)].sort();
  return db.transaction(() => writeSet(db, incidentId, loadTags(db, incidentId), next, at))();
}

/**
 * Adds and removes the named tags, keeping the rest, in one transaction. Adding a present tag or removing an
 * absent one is a no-op. The limit applies to the resulting set: `{ over: true }` and nothing is written when exceeded.
 */
export function patchTags(
  db: Db,
  incidentId: number,
  add: string[],
  remove: string[],
  at: Date,
): { over: true } | { over: false; changed: boolean; tags: string[] } {
  return db.transaction(() => {
    const current = loadTags(db, incidentId);
    const next = [...new Set([...current.filter((t) => !remove.includes(t)), ...add])].sort();
    if (next.length > TAG_LIMIT) return { over: true as const };
    return { over: false as const, ...writeSet(db, incidentId, current, next, at) };
  })();
}

function writeSet(
  db: Db,
  incidentId: number,
  current: string[],
  next: string[],
  at: Date,
): { changed: boolean; tags: string[] } {
  if (current.length === next.length && current.every((t, i) => t === next[i])) {
    return { changed: false, tags: current };
  }
  db.prepare('DELETE FROM incident_tags WHERE incident_id = ?').run(incidentId);
  const insert = db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?)');
  for (const t of next) insert.run(incidentId, t);
  addTimelineEntry(db, incidentId, 'note', `tags: ${next.join(', ')}`, undefined, at);
  return { changed: true, tags: next };
}

/**
 * Every tag in use with the number of incidents carrying it, any status, sorted by tag (`sort` 'name', the default)
 * or most used first, ties by tag (`sort` 'count').
 * A non-blank `prefix` (trimmed, lower-cased) keeps only tags starting with it; `%` and `_` are literal.
 */
export function loadTagCounts(db: Db, prefix?: string, sort: 'name' | 'count' = 'name'): { tag: string; count: number }[] {
  const orderBy = sort === 'count' ? 'count DESC, tag' : 'tag';
  const p = prefix?.trim().toLowerCase() ?? '';
  if (p === '') {
    return db
      .prepare(`SELECT tag, COUNT(*) AS count FROM incident_tags GROUP BY tag ORDER BY ${orderBy}`)
      .all() as { tag: string; count: number }[];
  }
  return db
    .prepare(
      `SELECT tag, COUNT(*) AS count FROM incident_tags WHERE substr(tag, 1, length(?)) = ? GROUP BY tag ORDER BY ${orderBy}`,
    )
    .all(p, p) as { tag: string; count: number }[];
}

/** Sources that raised three or more of these incidents, each with the time of its last one, for the logs. */
export function burstsBySource(rows: { id: number; created_at: string }[], tags: Map<number, string[]>): string[] {
  const raised = new Map<string, string[]>();
  for (const row of rows) {
    const source = tags.get(row.id)?.find((tag) => tag.startsWith('source:'));
    if (source) raised.set(source, [...(raised.get(source) ?? []), row.created_at].sort());
  }
  return [...raised]
    .filter(([, times]) => times.length >= 3)
    .map(([source, times]) => `${source} count=${times.length} last=${new Date(times[times.length - 1] as string).toISOString()}`);
}
