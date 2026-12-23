import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

let app: Hono;
let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
  app = createApp(db, { now: () => NOW });
  db.prepare("INSERT INTO services (name, owner_team) VALUES ('a', 't'), ('b', 't')").run();
});

const add = (service: number, severity: string, status: string, created: string, resolved: string | null = null) =>
  Number(
    db
      .prepare('INSERT INTO incidents (service_id, title, severity, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(service, 'x', severity, status, created, resolved).lastInsertRowid,
  );

const stats = async (id: string | number = 1) => {
  const res = await app.request(`/services/${id}/stats`);
  return { res, body: (await res.json()) as Record<string, unknown> };
};

describe('GET /services/:id/stats', () => {
  it('returns zeros and null for an empty service', async () => {
    const { res, body } = await stats();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      service_id: 1,
      open: { total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } },
      created: { last_7_days: 0, last_30_days: 0 },
      resolved: { last_7_days: 0, last_30_days: 0 },
      last_resolved: null,
      last_incident_at: null,
      last_incident: null,
      last_incident_owner_initials: null,
    });
  });

  it('counts only triggered and acknowledged as open, by severity', async () => {
    add(1, 'SEV1', 'triggered', ago(DAY));
    add(1, 'SEV1', 'acknowledged', ago(DAY));
    add(1, 'SEV3', 'triggered', ago(DAY));
    add(1, 'SEV2', 'resolved', ago(DAY), ago(1000));
    const { body } = await stats();
    expect(body.open).toEqual({ total: 3, by_severity: { SEV1: 2, SEV2: 0, SEV3: 1, SEV4: 0 } });
  });

  it('applies inclusive 7 and 30 day boundaries by created_at', async () => {
    add(1, 'SEV4', 'triggered', ago(7 * DAY));
    add(1, 'SEV4', 'triggered', ago(7 * DAY + 1000));
    add(1, 'SEV4', 'triggered', ago(30 * DAY));
    add(1, 'SEV4', 'triggered', ago(30 * DAY + 1000));
    add(1, 'SEV4', 'resolved', ago(DAY), ago(1000));
    const { body } = await stats();
    expect(body.created).toEqual({ last_7_days: 2, last_30_days: 4 });
  });

  it('counts resolved incidents by resolved_at with inclusive 7 and 30 day boundaries', async () => {
    add(1, 'SEV4', 'resolved', ago(40 * DAY), ago(7 * DAY));
    add(1, 'SEV4', 'resolved', ago(40 * DAY), ago(7 * DAY + 1000));
    add(1, 'SEV4', 'resolved', ago(40 * DAY), ago(30 * DAY));
    add(1, 'SEV4', 'resolved', ago(40 * DAY), ago(30 * DAY + 1000));
    add(1, 'SEV4', 'triggered', ago(DAY));
    add(2, 'SEV4', 'resolved', ago(DAY), ago(1000));
    const { body } = await stats();
    expect(body.resolved).toEqual({ last_7_days: 1, last_30_days: 3 });
  });

  it('picks the latest resolved_at, id as tiebreak', async () => {
    add(1, 'SEV4', 'resolved', ago(5 * DAY), ago(4 * DAY));
    add(1, 'SEV4', 'resolved', ago(5 * DAY), ago(2 * DAY));
    const tied = add(1, 'SEV4', 'resolved', ago(5 * DAY), ago(2 * DAY));
    const { body } = await stats();
    expect(body.last_resolved).toEqual({ id: tied, resolved_at: ago(2 * DAY) });
  });

  it('excludes other services', async () => {
    add(2, 'SEV1', 'triggered', ago(DAY));
    add(2, 'SEV1', 'resolved', ago(DAY), ago(1000));
    const { body } = await stats();
    expect(body.open).toEqual({ total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } });
    expect(body.created).toEqual({ last_7_days: 0, last_30_days: 0 });
    expect(body.last_resolved).toBeNull();
    expect(body.last_incident_at).toBeNull();
  });

  it('last_incident_at is the newest created_at of this service, any status', async () => {
    add(1, 'SEV4', 'resolved', ago(5 * DAY), ago(4 * DAY));
    add(1, 'SEV4', 'triggered', ago(2 * DAY));
    add(2, 'SEV1', 'triggered', ago(1000));
    expect((await stats()).body.last_incident_at).toBe(ago(2 * DAY));
    add(1, 'SEV2', 'resolved', ago(DAY), ago(500));
    expect((await stats()).body.last_incident_at).toBe(ago(DAY));
  });

  it.each(['triggered', 'acknowledged', 'resolved'])('last_incident carries id, status and created_at for a %s incident', async (status) => {
    add(2, 'SEV1', 'triggered', ago(1000));
    const id = add(1, 'SEV3', status, ago(DAY), status === 'resolved' ? ago(500) : null);
    expect((await stats()).body.last_incident).toEqual({ id, status, created_at: ago(DAY) });
  });

  it('last_incident is the newest of any status, the higher id on a created_at tie', async () => {
    add(1, 'SEV4', 'triggered', ago(3 * DAY));
    add(1, 'SEV4', 'resolved', ago(2 * DAY), ago(DAY));
    const tied = add(1, 'SEV4', 'triggered', ago(2 * DAY));
    expect((await stats()).body.last_incident).toEqual({ id: tied, status: 'triggered', created_at: ago(2 * DAY) });
  });

  it('last_incident_owner_initials abbreviates the owner of the newest incident', async () => {
    const id = add(1, 'SEV2', 'triggered', ago(DAY));
    expect((await stats()).body.last_incident_owner_initials).toBeNull();
    db.prepare("UPDATE incidents SET owner_name = 'Ana Silva', owner_email = 'ana@example.com' WHERE id = ?").run(id);
    expect((await stats()).body.last_incident_owner_initials).toBe('AS');
  });

  it('last_incident_owner_initials handles a one-word owner name', async () => {
    const id = add(1, 'SEV2', 'acknowledged', ago(DAY));
    db.prepare("UPDATE incidents SET owner_name = 'oncall', owner_email = 'oncall@example.com' WHERE id = ?").run(id);
    const { res, body } = await stats();
    expect(res.status).toBe(200);
    expect(body.last_incident_owner_initials).toBe('O');
  });

  it('last_incident is null when only another service has incidents', async () => {
    add(2, 'SEV1', 'triggered', ago(1000));
    expect((await stats()).body.last_incident).toBeNull();
  });

  it.each(['999', 'abc'])('404 naming the service for id %s', async (id) => {
    const { res, body } = await stats(id);
    expect(res.status).toBe(404);
    expect(body).toEqual({ error: `service ${id} not found` });
  });
});

describe('GET /services/:id/stats Cache-Control', () => {
  it('sends no-store on 200', async () => {
    const { res } = await stats();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on 404 for unknown and malformed ids', async () => {
    for (const id of [999, 'abc']) {
      const { res } = await stats(id);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });
});
