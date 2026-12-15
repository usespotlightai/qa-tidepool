import { z } from 'zod';
import type { Db } from './db.js';
import { addTimelineEntry } from './timeline.js';

export const TAG_LIMIT = 10;

// Trim, then validate. Uppercase is rejected, not lower-cased. The limit counts the set after duplicates collapse.
export const tagsSchema = z.strictObject({
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(40)
        .regex(/^[a-z0-9:_-]+$/),
    )
    .transform((tags) => [...new Set(tags)].sort())
    .refine((tags) => tags.length <= TAG_LIMIT, { message: `at most ${TAG_LIMIT} tags` }),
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
  return db.transaction(() => {
    const current = loadTags(db, incidentId);
    if (current.length === next.length && current.every((t, i) => t === next[i])) {
      return { changed: false, tags: current };
    }
    db.prepare('DELETE FROM incident_tags WHERE incident_id = ?').run(incidentId);
    const insert = db.prepare('INSERT INTO incident_tags (incident_id, tag) VALUES (?, ?)');
    for (const t of next) insert.run(incidentId, t);
    addTimelineEntry(db, incidentId, 'note', `tags: ${next.join(', ')}`, undefined, at);
    return { changed: true, tags: next };
  })();
}

/**
 * Every tag in use with the number of incidents carrying it, any status, sorted by tag.
 * A non-blank `prefix` (trimmed, lower-cased) keeps only tags starting with it; `%` and `_` are literal.
 */
export function loadTagCounts(db: Db, prefix?: string): { tag: string; count: number }[] {
  const p = prefix?.trim().toLowerCase() ?? '';
  if (p === '') {
    return db
      .prepare('SELECT tag, COUNT(*) AS count FROM incident_tags GROUP BY tag ORDER BY tag')
      .all() as { tag: string; count: number }[];
  }
  return db
    .prepare(
      'SELECT tag, COUNT(*) AS count FROM incident_tags WHERE substr(tag, 1, length(?)) = ? GROUP BY tag ORDER BY tag',
    )
    .all(p, p) as { tag: string; count: number }[];
}
