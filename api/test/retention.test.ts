import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { pruneResolvedIncidents } from '../src/retention.js';

const NOW = new Date('2026-12-01T00:00:00.000Z');
const daysAgo = (d: number): string => new Date(NOW.getTime() - d * 86400000).toISOString();

let db: Db;

const count = (table: string): number =>
  (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

function mk(resolvedAt: string | null, opts: { item?: 'open' | 'done' } = {}): number {
  const status = resolvedAt ? 'resolved' : 'triggered';
  const id = Number(
    db
      .prepare(
        "INSERT INTO incidents (service_id, title, severity, status, created_at, resolved_at) VALUES (1, 'x', 'SEV2', ?, ?, ?)",
      )
      .run(status, daysAgo(400), resolvedAt).lastInsertRowid,
  );
  db.prepare("INSERT INTO incident_timeline (incident_id, kind, body, created_at) VALUES (?, 'note', 'n', ?)").run(
    id,
    daysAgo(400),
  );
  db.prepare(
    "INSERT INTO incident_escalations (incident_id, from_name, to_name, to_email, created_at) VALUES (?, 'a', 'b', 'b@x', ?)",
  ).run(id, daysAgo(400));
  db.prepare("INSERT INTO incident_updates (incident_id, status, message, created_at) VALUES (?, 'investigating', 'm', ?)").run(
    id,
    daysAgo(400),
  );
  if (opts.item) {
    const pm = Number(
      db
        .prepare("INSERT INTO postmortems (incident_id, created_at, updated_at) VALUES (?, ?, ?)")
        .run(id, daysAgo(399), daysAgo(399)).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO action_items (postmortem_id, title, owner_email, due_date, status, created_at, updated_at) VALUES (?, 't', 'o@x', '2026-01-01', ?, ?, ?)",
    ).run(pm, opts.item, daysAgo(399), daysAgo(399));
  }
  return id;
}

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO services (name, owner_team) VALUES ('svc', 't')").run();
});

describe('pruneResolvedIncidents', () => {
  it('archives and deletes an old resolved incident with its children', () => {
    const id = mk(daysAgo(366), { item: 'done' });
    expect(pruneResolvedIncidents(db, NOW, 365)).toEqual({ pruned: 1 });
    expect(db.prepare('SELECT * FROM incident_archive').all()).toEqual([
      {
        id,
        service_id: 1,
        title: 'x',
        severity: 'SEV2',
        created_at: daysAgo(400),
        resolved_at: daysAgo(366),
        deleted_at: NOW.toISOString(),
      },
    ]);
    for (const t of ['incidents', 'incident_timeline', 'incident_escalations', 'incident_updates', 'postmortems', 'action_items']) {
      expect(count(t)).toBe(0);
    }
  });

  it('keeps incidents at the cutoff, younger, or unresolved', () => {
    mk(daysAgo(365));
    mk(daysAgo(10));
    mk(null);
    expect(pruneResolvedIncidents(db, NOW, 365)).toEqual({ pruned: 0 });
    expect(count('incidents')).toBe(3);
    expect(count('incident_archive')).toBe(0);
  });

  it('keeps an incident with an open action item until it is done', () => {
    const id = mk(daysAgo(500), { item: 'open' });
    expect(pruneResolvedIncidents(db, NOW, 365).pruned).toBe(0);
    db.prepare("UPDATE action_items SET status = 'done'").run();
    expect(pruneResolvedIncidents(db, NOW, 365).pruned).toBe(1);
    expect(db.prepare('SELECT id FROM incident_archive').all()).toEqual([{ id }]);
  });

  it('is atomic: a failed delete leaves no archive row and the incident intact', () => {
    mk(daysAgo(500));
    db.exec(
      "CREATE TRIGGER boom BEFORE DELETE ON incidents BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    expect(() => pruneResolvedIncidents(db, NOW, 365)).toThrow('boom');
    expect(count('incident_archive')).toBe(0);
    expect(count('incidents')).toBe(1);
    expect(count('incident_timeline')).toBe(1);
  });

  it('is idempotent and drains in batches of 100', () => {
    for (let i = 0; i < 105; i++) mk(daysAgo(400 + i));
    const keep = mk(daysAgo(1));
    expect(pruneResolvedIncidents(db, NOW, 365).pruned).toBe(100);
    expect(pruneResolvedIncidents(db, NOW, 365).pruned).toBe(5);
    expect(pruneResolvedIncidents(db, NOW, 365).pruned).toBe(0);
    expect(count('incident_archive')).toBe(105);
    expect(db.prepare('SELECT id FROM incidents').all()).toEqual([{ id: keep }]);
  });
});

describe('incident watchers', () => {
  it('prunes an incident that has watchers', () => {
    const id = mk(daysAgo(100));
    db.prepare("INSERT INTO incident_watchers (incident_id, email) VALUES (?, 'w@x.io')").run(id);
    expect(pruneResolvedIncidents(db, NOW, 30)).toEqual({ pruned: 1 });
    expect(count('incident_watchers')).toBe(0);
  });
});

describe('incident tags', () => {
  it('prunes an incident that has tags', () => {
    const id = mk(daysAgo(100));
    db.prepare("INSERT INTO incident_tags (incident_id, tag) VALUES (?, 'db'), (?, 'sev-review')").run(id, id);
    const kept = mk(daysAgo(10));
    db.prepare("INSERT INTO incident_tags (incident_id, tag) VALUES (?, 'kept')").run(kept);
    expect(pruneResolvedIncidents(db, NOW, 30)).toEqual({ pruned: 1 });
    expect(db.prepare('SELECT tag FROM incident_tags WHERE incident_id = ?').all(id)).toEqual([]);
    expect(count('incident_tags')).toBe(1);
  });
});
