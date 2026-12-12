import { z } from 'zod';
import type { Db } from './db.js';
import { addTimelineEntry } from './timeline.js';

export const WATCHER_LIMIT = 20;

const sortKey = (email: string): string => email.toLowerCase();
const byEmail = (a: string, b: string): number => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0);

// Trim, then validate. Case is kept; duplicates collapse case-insensitively (first spelling wins).
// The limit counts the list after duplicates collapse.
export const watchersSchema = z.strictObject({
  watchers: z
    .array(z.string().trim().max(254).email())
    .transform((emails) => {
      const seen = new Map<string, string>();
      for (const e of emails) if (!seen.has(sortKey(e))) seen.set(sortKey(e), e);
      return [...seen.values()].sort(byEmail);
    })
    .refine((emails) => emails.length <= WATCHER_LIMIT, { message: `at most ${WATCHER_LIMIT} watchers` }),
});

export function loadWatchers(db: Db, incidentId: number): string[] {
  return (
    db.prepare('SELECT email FROM incident_watchers WHERE incident_id = ?').all(incidentId) as {
      email: string;
    }[]
  )
    .map((r) => r.email)
    .sort(byEmail);
}

/** Replaces the list. `emails` must be deduplicated case-insensitively. Writes nothing when unchanged. */
export function replaceWatchers(
  db: Db,
  incidentId: number,
  emails: string[],
  at: Date,
): { changed: boolean; watchers: string[]; added: string[]; removed: string[] } {
  const next = [...emails].sort(byEmail);
  return db.transaction(() => {
    const current = loadWatchers(db, incidentId);
    if (current.length === next.length && current.every((e, i) => e === next[i])) {
      return { changed: false, watchers: current, added: [], removed: [] };
    }
    db.prepare('DELETE FROM incident_watchers WHERE incident_id = ?').run(incidentId);
    const insert = db.prepare('INSERT INTO incident_watchers (incident_id, email) VALUES (?, ?)');
    for (const e of next) insert.run(incidentId, e);
    const currentKeys = new Set(current.map(sortKey));
    const nextKeys = new Set(next.map(sortKey));
    const added = next.filter((e) => !currentKeys.has(sortKey(e)));
    const removed = current.filter((e) => !nextKeys.has(sortKey(e)));
    // A case-only respelling adds and removes nobody, so it leaves no note.
    if (added.length > 0 || removed.length > 0) {
      const parts: string[] = [];
      if (added.length > 0) parts.push(`added ${added.join(', ')}`);
      if (removed.length > 0) parts.push(`removed ${removed.join(', ')}`);
      addTimelineEntry(db, incidentId, 'note', `watchers: ${parts.join('; ')}`, undefined, at);
    }
    return { changed: true, watchers: next, added, removed };
  })();
}
