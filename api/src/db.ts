import Database from 'better-sqlite3';
import type { IncidentStatus, Severity } from './domain/types.js';

export type Db = Database.Database;

export type ServiceRow = {
  id: number;
  name: string;
  owner_team: string;
  priority: number;
  escalation_timeout_minutes: number;
  slo_target: number;
  archived_at: string | null;
};

export type MaintenanceRow = {
  id: number;
  service_id: number;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
};

export type IncidentRow = {
  id: number;
  service_id: number;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  responder: string | null;
  resolved_by: string | null;
  acknowledged_by: string | null;
  owner_name: string | null;
  owner_email: string | null;
};

export type PostmortemRow = {
  id: number;
  incident_id: number;
  summary: string;
  impact: string;
  root_cause: string;
  timeline: string;
  state: 'draft' | 'in_review' | 'published';
  created_at: string;
  updated_at: string;
  published_at: string | null;
};

export type ActionItemRow = {
  id: number;
  postmortem_id: number;
  title: string;
  owner_email: string;
  due_date: string;
  status: 'open' | 'done';
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type ActionItemListRow = ActionItemRow & {
  incident_id: number;
  service_id: number;
  service_name: string;
  overdue: boolean;
};

// Owner is both-or-neither. SQLite cannot add a table-level CHECK by ALTER, so the rule
// sits on owner_email; CREATE TABLE and ALTER use these same definitions.
const OWNER_COLUMNS = {
  owner_name: 'owner_name TEXT',
  owner_email: 'owner_email TEXT CHECK ((owner_name IS NULL) = (owner_email IS NULL))',
};

// Databases created before owners existed lack the columns. Idempotent.
function ensureOwnerColumns(db: Db): void {
  const present = new Set(
    (db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).map((c) => c.name),
  );
  // owner_name first: the owner_email CHECK references it.
  for (const [name, definition] of Object.entries(OWNER_COLUMNS)) {
    if (!present.has(name)) db.exec(`ALTER TABLE incidents ADD COLUMN ${definition}`);
  }
}

// Databases created before the assignee -> responder rename keep the old column. The in-place rename is
// atomic and keeps one source of truth. Idempotent: it runs only while `assignee` exists and `responder` does not.
function ensureResponderColumn(db: Db): void {
  const names = new Set((db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).map((c) => c.name));
  if (!names.has('assignee') || names.has('responder')) return;
  db.exec('ALTER TABLE incidents RENAME COLUMN assignee TO responder');
  console.info('migration incident_responder renamed');
}

// Webhook events queued before the rename still carry incident.assignee; payloads switch to responder only.
// Idempotent: only rows that still have the old key are touched.
function ensureResponderInWebhookPayloads(db: Db): void {
  const { changes } = db
    .prepare(
      `UPDATE webhook_events
       SET payload = json_remove(json_set(payload, '$.incident.responder', json_extract(payload, '$.incident.assignee')), '$.incident.assignee')
       WHERE json_valid(payload) AND json_type(payload, '$.incident.assignee') IS NOT NULL`,
    )
    .run();
  if (changes > 0) console.info(`migration webhook_event_responder rewritten=${changes}`);
}

const SEVERITY_RANK_COLUMN = 'severity_rank INTEGER CHECK (severity_rank BETWEEN 1 AND 4)';

// Databases created before severity_rank existed lack the column. The text severity stays the source of
// truth; rows written later by old code may carry a NULL rank. Idempotent: the backfill runs only in the
// branch that adds the column.
function ensureSeverityRank(db: Db): void {
  const present = (db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).some(
    (c) => c.name === 'severity_rank',
  );
  if (present) return;
  db.exec(`ALTER TABLE incidents ADD COLUMN ${SEVERITY_RANK_COLUMN}`);
  // The CHECK on severity guarantees SEV1..SEV4, so the cast is safe.
  const { changes } = db.prepare('UPDATE incidents SET severity_rank = CAST(substr(severity, 4) AS INTEGER)').run();
  console.info(`migration severity_rank added backfilled=${changes}`);
}

// Databases created before resolved_by existed lack the column. Nullable, no default. Idempotent.
function ensureResolvedByColumn(db: Db): void {
  const present = (db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).some(
    (c) => c.name === 'resolved_by',
  );
  if (!present) db.exec('ALTER TABLE incidents ADD COLUMN resolved_by TEXT');
}

// Databases created before acknowledged_by existed lack the column. Nullable, no default, no backfill. Idempotent.
function ensureAcknowledgedByColumn(db: Db): void {
  const present = (db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).some(
    (c) => c.name === 'acknowledged_by',
  );
  if (!present) db.exec('ALTER TABLE incidents ADD COLUMN acknowledged_by TEXT');
}

const SERVICE_COLUMNS = {
  priority: 'priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5)',
  escalation_timeout_minutes:
    'escalation_timeout_minutes INTEGER NOT NULL DEFAULT 15 CHECK (escalation_timeout_minutes BETWEEN 1 AND 1440)',
  slo_target: 'slo_target REAL NOT NULL DEFAULT 99.9 CHECK (slo_target BETWEEN 90 AND 99.999)',
  archived_at: 'archived_at TEXT',
};

// Databases created before service priority existed lack the column. Idempotent.
function ensureServiceColumns(db: Db): void {
  const present = new Set(
    (db.prepare('PRAGMA table_info(services)').all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, definition] of Object.entries(SERVICE_COLUMNS)) {
    if (!present.has(name)) db.exec(`ALTER TABLE services ADD COLUMN ${definition}`);
  }
}

// Databases created before SMS paging lack the optional phone column. Idempotent.
function ensureRotationPhoneColumn(db: Db): void {
  const present = (db.prepare('PRAGMA table_info(service_rotation_people)').all() as { name: string }[]).some(
    (c) => c.name === 'phone',
  );
  if (!present) db.exec('ALTER TABLE service_rotation_people ADD COLUMN phone TEXT');
}

// Databases created before maintenance.started events lack started_event_at. When adding it, mark every
// window already active or past so nothing fires retroactively. applySchema has no injected clock, so this
// one-off migration uses new Date(). Idempotent: the backfill runs only in the branch that adds the column.
function ensureMaintenanceColumns(db: Db): void {
  const present = (db.prepare('PRAGMA table_info(maintenance_windows)').all() as { name: string }[]).some(
    (c) => c.name === 'started_event_at',
  );
  if (present) return;
  db.exec('ALTER TABLE maintenance_windows ADD COLUMN started_event_at TEXT');
  const at = new Date().toISOString();
  db.prepare('UPDATE maintenance_windows SET started_event_at = ? WHERE starts_at <= ?').run(at, at);
}

const TIMELINE_KIND_COLUMN =
  "kind TEXT NOT NULL CHECK (kind IN ('note', 'status_change', 'escalation', 'notification'))";

// Databases created before escalations or notifications lack the newer kinds. SQLite cannot alter a
// CHECK, so rebuild the table, keeping ids. Nothing references incident_timeline. Idempotent.
function ensureTimelineKinds(db: Db): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'incident_timeline'")
    .get() as { sql: string } | undefined;
  if (!row || row.sql.includes("'notification'")) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE incident_timeline_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        incident_id INTEGER NOT NULL REFERENCES incidents(id),
        ${TIMELINE_KIND_COLUMN},
        body TEXT NOT NULL,
        author TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO incident_timeline_new (id, incident_id, kind, body, author, created_at)
        SELECT id, incident_id, kind, body, author, created_at FROM incident_timeline;
      DROP TABLE incident_timeline;
      ALTER TABLE incident_timeline_new RENAME TO incident_timeline;
    `);
  })();
}

// Service names must be unique ignoring case and surrounding spaces. The DB index uses SQLite lower(trim(name)):
// trim strips only spaces and lower folds only ASCII, so non-ASCII case differences (É vs é) are NOT folded by
// the DB. The services route also compares with JS normalisation (as ingest does) to cover that.
// Databases created before the index may hold duplicates. The lowest id keeps its name (ingest already
// resolves to it); every other row is renamed "<trimmed name> (<n>)", never deleted or merged, so ids and
// everything that references them are untouched. Each rename is recorded in service_name_migrations.
// Idempotent: once the index exists there are no duplicates, so the scan is skipped.
// Normalise exactly as the index does, by asking SQLite.
const dbNorm = (db: Db, name: string): string =>
  (db.prepare('SELECT lower(trim(?)) AS n').get(name) as { n: string }).n;

function ensureUniqueServiceNames(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_name_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      old_name TEXT NOT NULL,
      new_name TEXT NOT NULL,
      migrated_at TEXT NOT NULL
    )
  `);
  const indexed = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_services_name_unique'")
    .get();
  if (!indexed) {
    const rows = db.prepare('SELECT id, name FROM services ORDER BY id').all() as { id: number; name: string }[];
    const taken = new Set(rows.map((r) => dbNorm(db, r.name)));
    const seen = new Set<string>();
    const at = new Date().toISOString();
    const rename = db.prepare('UPDATE services SET name = ? WHERE id = ?');
    const record = db.prepare(
      'INSERT INTO service_name_migrations (service_id, old_name, new_name, migrated_at) VALUES (?, ?, ?, ?)',
    );
    let renamed = 0;
    for (const r of rows) {
      const key = dbNorm(db, r.name);
      if (!seen.has(key)) {
        seen.add(key);
        continue;
      }
      const base = r.name.replace(/^ +| +$/g, '');
      let n = 2;
      let candidate = `${base} (${n})`;
      while (taken.has(dbNorm(db, candidate))) candidate = `${base} (${++n})`;
      taken.add(dbNorm(db, candidate));
      rename.run(candidate, r.id);
      record.run(r.id, r.name, candidate, at);
      renamed++;
      console.info(
        `migration service_name_dedup renamed id=${r.id} old=${JSON.stringify(r.name)} new=${JSON.stringify(candidate)}`,
      );
    }
    console.info(`migration service_name_dedup renamed=${renamed}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_services_name_unique ON services (lower(trim(name)))');
}

// All schema setup runs in one transaction: on a file DB each autocommitted DDL statement costs its own
// fsync, which made a fresh open slow enough to time out tests on slow CI disks. It also makes migration atomic.
function applySchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      owner_team TEXT NOT NULL,
      ${SERVICE_COLUMNS.priority},
      ${SERVICE_COLUMNS.escalation_timeout_minutes},
      ${SERVICE_COLUMNS.slo_target},
      ${SERVICE_COLUMNS.archived_at}
    )
  `);
  ensureServiceColumns(db);
  ensureUniqueServiceNames(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id),
      title TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
      status TEXT NOT NULL DEFAULT 'triggered'
        CHECK (status IN ('triggered', 'acknowledged', 'resolved')),
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      responder TEXT,
      ${OWNER_COLUMNS.owner_name},
      ${OWNER_COLUMNS.owner_email},
      ${SEVERITY_RANK_COLUMN},
      resolved_by TEXT,
      acknowledged_by TEXT
    )
  `);
  ensureResponderColumn(db);
  ensureOwnerColumns(db);
  ensureSeverityRank(db);
  ensureResolvedByColumn(db);
  ensureAcknowledgedByColumn(db);
  // Case-insensitive owner lookups (list filter, task 3/5). After ensureOwnerColumns so old DBs have the column.
  db.exec('CREATE INDEX IF NOT EXISTS idx_incidents_owner_email ON incidents (lower(owner_email))');
  // Keyset pagination of GET /incidents (created_at DESC, id DESC).
  db.exec('CREATE INDEX IF NOT EXISTS idx_incidents_created_id ON incidents (created_at DESC, id DESC)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id),
      ${TIMELINE_KIND_COLUMN},
      body TEXT NOT NULL,
      author TEXT,
      created_at TEXT NOT NULL
    )
  `);
  ensureTimelineKinds(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_escalations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id),
      from_name TEXT NOT NULL,
      to_name TEXT NOT NULL,
      to_email TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_incident_escalations_incident ON incident_escalations (incident_id, id)',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id),
      status TEXT NOT NULL CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_incident_updates_incident ON incident_updates (incident_id, id)',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_tags (
      incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (incident_id, tag)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_incident_tags_tag ON incident_tags (tag)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_watchers (
      incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      PRIMARY KEY (incident_id, email)
    )
  `);
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_incident_watchers_email ON incident_watchers (incident_id, LOWER(email))',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS postmortems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL UNIQUE REFERENCES incidents(id),
      summary TEXT NOT NULL DEFAULT '',
      impact TEXT NOT NULL DEFAULT '',
      root_cause TEXT NOT NULL DEFAULT '',
      timeline TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'in_review', 'published')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      published_at TEXT
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS action_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      postmortem_id INTEGER NOT NULL REFERENCES postmortems(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      owner_email TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    )
  `);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_action_items_postmortem ON action_items (postmortem_id, due_date, id)',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_archive (
      id INTEGER PRIMARY KEY,
      service_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      severity TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT NOT NULL,
      deleted_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS oncall_rotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team TEXT NOT NULL,
      person TEXT NOT NULL,
      position INTEGER NOT NULL,
      rotation_start TEXT NOT NULL,
      UNIQUE (team, position)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_rotations (
      service_id INTEGER PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
      handover_weekday INTEGER NOT NULL CHECK (handover_weekday BETWEEN 0 AND 6),
      start_date TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_rotation_people (
      service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      UNIQUE (service_id, position)
    )
  `);
  ensureRotationPhoneColumn(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS budget_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      triggered_at TEXT NOT NULL,
      resolved_at TEXT,
      burn_rate_1h REAL NOT NULL,
      threshold REAL NOT NULL
    )
  `);
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_alerts_open ON budget_alerts (service_id) WHERE resolved_at IS NULL',
  );
  db.exec('CREATE INDEX IF NOT EXISTS idx_budget_alerts_service ON budget_alerts (service_id, id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS maintenance_windows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      canceled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  ensureMaintenanceColumns(db);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_maintenance_service_starts ON maintenance_windows (service_id, starts_at)',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS probe_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      probe TEXT NOT NULL,
      service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
      status_code INTEGER,
      latency_ms INTEGER NOT NULL,
      error TEXT,
      checked_at TEXT NOT NULL,
      received_at TEXT NOT NULL
    )
  `);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_probe_results_key ON probe_results (probe, service_id, checked_at)',
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      event_types TEXT NOT NULL,
      service_id INTEGER REFERENCES services(id) ON DELETE CASCADE,
      paused INTEGER NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_service ON webhook_subscriptions (service_id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('email', 'slack')),
      name TEXT NOT NULL DEFAULT '',
      address TEXT,
      webhook_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_notification_channels_team ON notification_channels (team, id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES webhook_events(id) ON DELETE CASCADE,
      subscription_id INTEGER NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id INTEGER NOT NULL REFERENCES webhook_deliveries(id) ON DELETE CASCADE,
      attempt INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      status_code INTEGER,
      error TEXT,
      succeeded INTEGER NOT NULL
    )
  `);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries (status, next_attempt_at)',
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_sub ON webhook_deliveries (subscription_id, id DESC)',
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_webhook_attempts_delivery ON webhook_attempts (delivery_id, attempt)',
  );
  ensureResponderInWebhookPayloads(db);
}

export function openDb(path: string): Db {
  const db = new Database(path);
  // Must stay outside the transaction: the pragma is a no-op inside one.
  db.pragma('foreign_keys = ON');
  db.transaction(() => applySchema(db))();
  return db;
}
