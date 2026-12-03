import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { buildOldDb, tmpDbDir } from './support/tmp-db.js';

const dir = tmpDbDir('tidepool-acknowledged-by-');

describe('acknowledge sets acknowledged_by', () => {
  let db: Db;
  let svc: number;
  const app = () => createApp(db);
  const post = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
    app().request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const mk = async (responder?: string, severity = 'SEV1') =>
    ((await (await post('/incidents', {}, { service_id: svc, title: 't', severity, responder })).json()) as { id: number }).id;
  const ackBy = (id: number) =>
    (db.prepare('SELECT acknowledged_by AS a FROM incidents WHERE id = ?').get(id) as { a: string | null }).a;

  beforeEach(async () => {
    db = openDb(':memory:');
    svc = ((await (await post('/services', {}, { name: 'checkout', owner_team: 'payments' })).json()) as { id: number }).id;
  });

  it('uses the trimmed header, which wins over the responder, and shows it in GET /incidents/:id', async () => {
    const id = await mk('alice');
    const res = await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': ' bob ' });
    expect(((await res.json()) as { acknowledged_by: string }).acknowledged_by).toBe('bob');
    const got = (await (await app().request(`/incidents/${id}`)).json()) as { acknowledged_by: string | null };
    expect(got.acknowledged_by).toBe('bob');
  });

  it('falls back to the responder for a blank or missing header', async () => {
    const a = await mk('alice');
    await post(`/incidents/${a}/acknowledge`, { 'X-Tidepool-User': '   ' });
    expect(ackBy(a)).toBe('alice');
    const b = await mk('carol');
    await post(`/incidents/${b}/acknowledge`);
    expect(ackBy(b)).toBe('carol');
  });

  it('is null with neither header nor responder, and before acknowledge', async () => {
    const id = await mk();
    expect(ackBy(id)).toBeNull();
    await post(`/incidents/${id}/acknowledge`);
    expect(ackBy(id)).toBeNull();
  });

  it('a second acknowledge 409s and does not overwrite', async () => {
    const id = await mk('alice');
    await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': 'bob' });
    expect((await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': 'eve' })).status).toBe(409);
    expect(ackBy(id)).toBe('bob');
  });

  it('resolve keeps it and reopen clears it', async () => {
    const id = await mk('alice');
    await post(`/incidents/${id}/acknowledge`, { 'X-Tidepool-User': 'bob' });
    await post(`/incidents/${id}/resolve`, { 'X-Tidepool-User': 'carol' });
    expect(ackBy(id)).toBe('bob');
    await post(`/incidents/${id}/reopen`);
    expect(ackBy(id)).toBeNull();
  });
});

describe('acknowledged_by on old databases', () => {
  it('adds the column and leaves old rows NULL', () => {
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
        INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, assignee, severity_rank)
          VALUES (1,'old','SEV1','acknowledged','x','y','asg',1);
      `);
    });
    const db = openDb(path);
    expect((db.prepare('SELECT acknowledged_by AS a FROM incidents').get() as { a: string | null }).a).toBeNull();
  });
});
