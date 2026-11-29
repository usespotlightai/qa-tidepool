import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { loadServiceRotation, saveServiceRotation } from '../src/service-rotations.js';

const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'tidepool-')), 'test.db');
const ppl = (...n: string[]) => n.map((x) => ({ name: x, email: `${x}@x.io` }));
const count = (db: ReturnType<typeof openDb>, t: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;

const setup = () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments')").run();
  return db;
};

describe('service rotation storage', () => {
  it('returns undefined when none exists', () => {
    expect(loadServiceRotation(setup(), 1)).toBeUndefined();
  });

  it('round-trips keeping order, and replaces on save', () => {
    const db = setup();
    const r = { people: ppl('c', 'a', 'b'), handover_weekday: 3, start_date: '2025-01-01' };
    saveServiceRotation(db, 1, r);
    expect(loadServiceRotation(db, 1)).toEqual(r);
    const r2 = { people: ppl('z'), handover_weekday: 0, start_date: '2025-02-02' };
    saveServiceRotation(db, 1, r2);
    expect(loadServiceRotation(db, 1)).toEqual(r2);
    expect(count(db, 'service_rotation_people')).toBe(1);
  });

  it('rejects a weekday of 7 and leaves nothing behind', () => {
    const db = setup();
    expect(() =>
      saveServiceRotation(db, 1, { people: ppl('a'), handover_weekday: 7, start_date: '2025-01-01' }),
    ).toThrow();
    expect(count(db, 'service_rotation_people')).toBe(0);
  });

  it('is removed when the service is deleted', () => {
    const db = setup();
    saveServiceRotation(db, 1, { people: ppl('a', 'b'), handover_weekday: 1, start_date: '2025-01-06' });
    db.prepare('DELETE FROM services WHERE id = 1').run();
    expect(count(db, 'service_rotations')).toBe(0);
    expect(count(db, 'service_rotation_people')).toBe(0);
  });

  it('opens an old db without the new tables, idempotently', () => {
    const path = tmpPath();
    const old = new Database(path);
    old.exec(`
      CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner_team TEXT NOT NULL);
      INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments');
    `);
    old.close();
    const db = openDb(path);
    expect(loadServiceRotation(db, 1)).toBeUndefined();
    db.close();
    const again = openDb(path);
    expect(loadServiceRotation(again, 1)).toBeUndefined();
    again.close();
  });
});

describe('DELETE /services/:id with a rotation', () => {
  const rot = { people: ppl('a'), handover_weekday: 1, start_date: '2025-01-06' };
  const mk = () => {
    const db = openDb(':memory:');
    const app = createApp(db);
    return { db, app };
  };
  const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('returns 409 and keeps the rotation when incidents exist', async () => {
    const { db, app } = mk();
    await post(app, '/services', { name: 'checkout', owner_team: 'payments' });
    saveServiceRotation(db, 1, rot);
    expect((await post(app, '/incidents', { service_id: 1, title: 'down', severity: 'SEV2' })).status).toBe(201);
    expect((await app.request('/services/1', { method: 'DELETE' })).status).toBe(409);
    expect(loadServiceRotation(db, 1)).toEqual(rot);
  });

  it('returns 204 and removes the rotation otherwise', async () => {
    const { db, app } = mk();
    await post(app, '/services', { name: 'checkout', owner_team: 'payments' });
    saveServiceRotation(db, 1, rot);
    expect((await app.request('/services/1', { method: 'DELETE' })).status).toBe(204);
    expect(loadServiceRotation(db, 1)).toBeUndefined();
    expect(count(db, 'service_rotation_people')).toBe(0);
  });
});
