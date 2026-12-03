import { join } from 'node:path';
import { copyFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { buildOldDb, tmpDbDir } from './support/tmp-db.js';

const dir = tmpDbDir('tidepool-resolved-by-');

describe('resolve sets resolved_by', () => {
  let db: Db;
  let svc: number;
  const app = () => createApp(db);
  const post = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
    app().request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const mk = async (responder?: string, severity = 'SEV4') =>
    ((await (await post('/incidents', {}, { service_id: svc, title: 't', severity, responder })).json()) as { id: number }).id;
  const resolvedBy = (id: number) =>
    (db.prepare('SELECT resolved_by AS r FROM incidents WHERE id = ?').get(id) as { r: string | null }).r;

  beforeEach(async () => {
    db = openDb(':memory:');
    svc = ((await (await post('/services', {}, { name: 'checkout', owner_team: 'payments' })).json()) as { id: number }).id;
  });

  it('uses the header, which wins over the assignee', async () => {
    const id = await mk('alice');
    const res = await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': ' bob ' });
    expect(((await res.json()) as { resolved_by: string }).resolved_by).toBe('bob');
    expect(resolvedBy(id)).toBe('bob');
  });

  it('falls back to the assignee for a blank or missing header', async () => {
    const a = await mk('alice');
    await post(`/incidents/${a}/resolve`, { 'X-Tidepool-User': '   ' });
    expect(resolvedBy(a)).toBe('alice');
    const b = await mk('carol');
    await post(`/incidents/${b}/resolve`);
    expect(resolvedBy(b)).toBe('carol');
  });

  it('is null with neither header nor assignee', async () => {
    const id = await mk();
    await post(`/incidents/${id}/resolve`);
    expect(resolvedBy(id)).toBeNull();
  });

  it('acknowledge does not set it, and 409s leave it untouched', async () => {
    const id = await mk('alice', 'SEV1');
    expect((await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': 'x' })).status).toBe(409);
    expect(resolvedBy(id)).toBeNull();
    await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': 'x' });
    expect(resolvedBy(id)).toBeNull();
    await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': 'bob' });
    expect((await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': 'eve' })).status).toBe(409);
    expect(resolvedBy(id)).toBe('bob');
  });
});

describe('resolved_by backfill', () => {
  let info: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => info.mockRestore());
  const filled = (): string[] =>
    info.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('migration resolved_by_backfill'));

  it('adds the column, fills from the latest qualifying entry, and is idempotent', () => {
    const path = join(dir, 'old.db');
    buildOldDb(path, (old) => {
      old.exec(`
        CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL,
          priority INTEGER NOT NULL DEFAULT 3, escalation_timeout_minutes INTEGER NOT NULL DEFAULT 15,
          slo_target REAL NOT NULL DEFAULT 99.9);
        CREATE TABLE incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, service_id INTEGER NOT NULL, title TEXT NOT NULL,
          severity TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'triggered', created_at TEXT NOT NULL,
          acknowledged_at TEXT, resolved_at TEXT, assignee TEXT, owner_name TEXT, owner_email TEXT, severity_rank INTEGER);
        CREATE TABLE incident_timeline (id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id INTEGER NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('note','status_change','escalation','notification')),
          body TEXT NOT NULL, author TEXT, created_at TEXT NOT NULL);
        INSERT INTO services (name, owner_team) VALUES ('s', 't');
        INSERT INTO incidents (service_id, title, severity, status, created_at, assignee, severity_rank) VALUES
          (1,'latest wins','SEV1','resolved','x','asg',1),
          (1,'ignored','SEV1','resolved','x','asg',1),
          (1,'open','SEV1','triggered','x','asg',1),
          (1,'manual','SEV1','resolved','x','asg',1);
        INSERT INTO incident_timeline (incident_id, kind, body, author, created_at) VALUES
          (1,'status_change','Resolved','first','x'),
          (1,'status_change','status resolved',' second ','x'),
          (2,'status_change','Resolved',NULL,'x'),
          (2,'status_change','Resolved','  ','x'),
          (2,'status_change','Acknowledged','ann','x'),
          (2,'note','Resolved','bob','x'),
          (3,'status_change','Resolved','cat','x'),
          (4,'status_change','Resolved','dan','x');
      `);
    });
    const first = openDb(path);
    const rows = () =>
      first.prepare('SELECT id, resolved_by AS r FROM incidents ORDER BY id').all() as { id: number; r: string | null }[];
    expect(rows().map((r) => r.r)).toEqual(['second', null, null, 'dan']);
    expect(filled()).toEqual(['migration resolved_by_backfill filled=2']);
    first.exec("UPDATE incidents SET resolved_by = 'manual' WHERE id = 4");
    first.close();
    // Reopen a copy so manual values persist across the second startup.
    const copy = join(dir, 'copy.db');
    copyFileSync(path, copy);
    info.mockClear();
    const second = openDb(copy);
    expect(
      (second.prepare('SELECT resolved_by AS r FROM incidents ORDER BY id').all() as { r: string | null }[]).map((r) => r.r),
    ).toEqual(['second', null, null, 'manual']);
    expect(filled()).toEqual(['migration resolved_by_backfill filled=0']);
  });
});
