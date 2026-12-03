import { join } from 'node:path';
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

  const entries = (id: number) =>
    db.prepare("SELECT body, author, created_at AS at FROM incident_timeline WHERE incident_id = ? AND kind = 'status_change' ORDER BY id")
      .all(id) as { body: string; author: string | null; at: string }[];

  it('acknowledge and resolve write status_change entries with the header author, else the responder', async () => {
    const id = await mk('alice', 'SEV1');
    await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': ' bob ' });
    await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': '  ' });
    const inc = (await (await app().request(`/incidents/${id}`)).json()) as { acknowledged_at: string; resolved_at: string };
    expect(entries(id)).toEqual([
      { body: 'Incident acknowledged', author: 'bob', at: inc.acknowledged_at },
      { body: 'Incident resolved', author: 'alice', at: inc.resolved_at },
    ]);
  });

  it('author is null with neither header nor responder', async () => {
    const id = await mk();
    await post(`/incidents/${id}/resolve`);
    expect(entries(id).map((e) => [e.body, e.author])).toEqual([['Incident resolved', null]]);
  });

  it('a 409 writes no entry', async () => {
    const a = await mk('alice', 'SEV1');
    await post(`/incidents/${a}/resolve`);
    expect(entries(a)).toEqual([]);
    await post(`/incidents/${a}/acknowledge`);
    await post(`/incidents/${a}/acknowledge`);
    expect(entries(a)).toHaveLength(1);
  });

  it('a postmortem draft has no duplicate status entries', async () => {
    const id = await mk('alice', 'SEV1');
    await post(`/incidents/${id}/acknowledge`);
    await post(`/incidents/${id}/resolve`);
    const pm = (await (await post(`/incidents/${id}/postmortem`)).json()) as { timeline: { kind: string; text: string }[] };
    const texts = pm.timeline.filter((t) => t.kind === 'status_change').map((t) => t.text);
    expect(texts.filter((t) => /acknowledged/.test(t))).toHaveLength(1);
    expect(texts.filter((t) => /resolved/.test(t))).toHaveLength(1);
  });
});

describe('resolved_by on old databases', () => {
  it('adds the column, logs no backfill and leaves old rows NULL', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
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
        INSERT INTO incidents (service_id, title, severity, status, created_at, assignee, severity_rank)
          VALUES (1,'old','SEV1','resolved','x','asg',1);
        INSERT INTO incident_timeline (incident_id, kind, body, author, created_at) VALUES (1,'status_change','Resolved','dan','x');
      `);
    });
    const db = openDb(path);
    expect((db.prepare('SELECT resolved_by AS r FROM incidents').get() as { r: string | null }).r).toBeNull();
    expect(info.mock.calls.some((c: unknown[]) => String(c[0]).includes('resolved_by_backfill'))).toBe(false);
    info.mockRestore();
  });
});
