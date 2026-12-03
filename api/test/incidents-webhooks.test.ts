import { beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { openDb, type Db, type IncidentRow } from '../src/db.js';
import { incidentEventData, type EventRow } from '../src/webhook-events.js';

let db: Db;
let app: Hono;
let t: Date;
let svc: number;
let other: number;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const mkService = async (name: string) =>
  ((await (await send('POST', '/services', { name, owner_team: 'payments' })).json()) as {
    id: number;
  }).id;
const create = async (extra: Record<string, unknown> = {}) => {
  const res = await send('POST', '/incidents', {
    service_id: svc,
    title: 'db down',
    severity: 'SEV1',
    ...extra,
  });
  return { res, body: (await res.json()) as IncidentRow };
};
const events = (): EventRow[] =>
  db.prepare('SELECT * FROM webhook_events ORDER BY id').all() as EventRow[];
const count = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const stored = (id: number): IncidentRow =>
  db.prepare('SELECT * FROM incidents WHERE id = ?').get(id) as IncidentRow;
const sub = (types: string[], serviceId: number | null = null, paused = 0): number =>
  Number(
    db
      .prepare(
        `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, created_at, updated_at)
         VALUES ('https://example.com/h', 'secretsecretsecret', ?, ?, ?, ?, ?)`,
      )
      .run(JSON.stringify(types), serviceId, paused, t.toISOString(), t.toISOString())
      .lastInsertRowid,
  );
const deliveriesFor = (subId: number): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE subscription_id = ?').get(subId) as {
    n: number;
  }).n;

beforeEach(async () => {
  t = new Date('2026-01-07T12:00:00Z');
  db = openDb(':memory:');
  app = createApp(db, { now: () => t });
  svc = await mkService('checkout');
  other = await mkService('search');
});

describe('incident webhook events', () => {
  it('create records one incident.created with the stored incident', async () => {
    const { res, body } = await create();
    expect(res.status).toBe(201);
    const ev = events();
    expect(ev).toHaveLength(1);
    expect(ev[0]?.type).toBe('incident.created');
    expect(ev[0]?.service_id).toBe(svc);
    expect(ev[0]?.created_at).toBe(t.toISOString());
    const data = JSON.parse(ev[0]?.payload ?? '') as { incident: Record<string, unknown> };
    expect(data).toEqual(incidentEventData(stored(body.id)));
    expect(Object.keys(data.incident).sort()).toEqual(
      ['acknowledged_at', 'created_at', 'id', 'resolved_at', 'responder', 'service_id', 'severity', 'status', 'title'],
    );
  });

  it('acknowledge then resolve record one event each', async () => {
    const { body } = await create();
    t = new Date(t.getTime() + 60_000);
    expect((await send('POST', `/incidents/${body.id}/acknowledge`)).status).toBe(200);
    expect((await send('POST', `/incidents/${body.id}/resolve`)).status).toBe(200);
    const ev = events();
    expect(ev.map((e) => e.type)).toEqual([
      'incident.created',
      'incident.acknowledged',
      'incident.resolved',
    ]);
    const ack = JSON.parse(ev[1]?.payload ?? '') as { incident: IncidentRow };
    expect(ack.incident.status).toBe('acknowledged');
    expect(ack.incident.acknowledged_at).toBe(t.toISOString());
    const res = JSON.parse(ev[2]?.payload ?? '') as { incident: IncidentRow };
    expect(res.incident.status).toBe('resolved');
    expect(res.incident.resolved_at).toBe(t.toISOString());
  });

  it('reopen restores triggered, clears fields, records timeline and incident.reopened', async () => {
    const { body } = await create();
    const reopenSub = sub(['incident.reopened']);
    const resolvedOnly = sub(['incident.resolved']);
    const otherSvc = sub(['incident.reopened'], other);
    await send('POST', `/incidents/${body.id}/acknowledge`, undefined);
    await app.request(`/incidents/${body.id}/resolve`, { method: 'POST', headers: { 'X-Tidepool-User': 'ann' } });
    t = new Date(t.getTime() + 60_000);
    const res = await app.request(`/incidents/${body.id}/reopen`, { method: 'POST', headers: { 'X-Tidepool-User': 'bob' } });
    expect(res.status).toBe(200);
    const row = (await res.json()) as IncidentRow;
    expect(row.status).toBe('triggered');
    expect(row.resolved_at).toBeNull();
    expect(row.resolved_by).toBeNull();
    expect(row.acknowledged_at).toBeNull();
    const last = events().at(-1);
    expect(last?.type).toBe('incident.reopened');
    expect(JSON.parse(last?.payload ?? '')).toEqual(incidentEventData(stored(body.id)));
    expect(deliveriesFor(reopenSub)).toBe(1);
    expect(deliveriesFor(resolvedOnly)).toBe(1);
    expect(deliveriesFor(otherSvc)).toBe(0);
    const entry = db
      .prepare("SELECT * FROM incident_timeline WHERE incident_id = ? AND kind = 'status_change' ORDER BY id DESC")
      .get(body.id) as { body: string; author: string | null } | undefined;
    expect(entry?.body).toBe('Incident reopened');
    expect(entry?.author).toBe('bob');
  });

  it('reopen is 409 unless resolved, 404 when unknown, and a full cycle works', async () => {
    const { body } = await create();
    const base = count('webhook_events');
    expect((await send('POST', `/incidents/${body.id}/reopen`)).status).toBe(409);
    await send('POST', `/incidents/${body.id}/acknowledge`);
    expect((await send('POST', `/incidents/${body.id}/reopen`)).status).toBe(409);
    await send('POST', `/incidents/${body.id}/resolve`);
    expect((await send('POST', '/incidents/9999/reopen')).status).toBe(404);
    expect(count('webhook_events')).toBe(base + 2);
    expect((await send('POST', `/incidents/${body.id}/reopen`)).status).toBe(200);
    expect((await send('POST', `/incidents/${body.id}/reopen`)).status).toBe(409);
    expect((await send('POST', `/incidents/${body.id}/resolve`)).status).toBe(409);
    expect((await send('POST', `/incidents/${body.id}/acknowledge`)).status).toBe(200);
    expect((await send('POST', `/incidents/${body.id}/resolve`)).status).toBe(200);
  });

  it('SEV4 direct resolve records only incident.resolved after created', async () => {
    const { body } = await create({ severity: 'SEV4' });
    expect((await send('POST', `/incidents/${body.id}/resolve`)).status).toBe(200);
    expect(events().map((e) => e.type)).toEqual(['incident.created', 'incident.resolved']);
  });

  it('rejected transitions and PATCH record nothing', async () => {
    const { body } = await create();
    const base = count('webhook_events');
    expect((await send('POST', `/incidents/${body.id}/resolve`)).status).toBe(409);
    await send('POST', `/incidents/${body.id}/acknowledge`);
    expect((await send('POST', `/incidents/${body.id}/acknowledge`)).status).toBe(409);
    await send('POST', `/incidents/${body.id}/resolve`);
    expect((await send('POST', `/incidents/${body.id}/resolve`)).status).toBe(409);
    expect((await send('POST', '/incidents/9999/acknowledge')).status).toBe(404);
    expect(count('webhook_events')).toBe(base + 2);
    const before = count('webhook_events');
    expect((await send('PATCH', `/incidents/${body.id}`, { title: 'new' })).status).toBe(200);
    expect((await send('PATCH', `/incidents/${body.id}`, { status: 'resolved' })).status).toBe(400);
    expect((await send('POST', '/incidents', { service_id: svc })).status).toBe(400);
    expect((await send('POST', '/incidents', { service_id: 9999, title: 'x', severity: 'SEV1' })).status).toBe(400);
    expect(count('webhook_events')).toBe(before);
  });

  it('creates pending deliveries only for matching subscriptions', async () => {
    const match = sub(['incident.created'], svc);
    const all = sub(['incident.created', 'incident.resolved'], null);
    const otherSvc = sub(['incident.created'], other);
    const otherType = sub(['incident.resolved'], svc);
    const paused = sub(['incident.created'], svc, 1);
    await create();
    expect(deliveriesFor(match)).toBe(1);
    expect(deliveriesFor(all)).toBe(1);
    expect(deliveriesFor(otherSvc)).toBe(0);
    expect(deliveriesFor(otherType)).toBe(0);
    expect(deliveriesFor(paused)).toBe(0);
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'pending'").get() as { n: number }).n,
    ).toBe(2);
  });

  it('records the capped severity in a maintenance window, and the forced one with force_severity', async () => {
    const iso = (m: number) => new Date(t.getTime() + m * 60_000).toISOString();
    const w = await send('POST', `/services/${svc}/maintenance`, {
      title: 'upgrade',
      starts_at: iso(10),
      ends_at: iso(60),
    });
    expect(w.status).toBe(201);
    t = new Date(t.getTime() + 20 * 60_000);
    const capped = await create();
    const forced = await create({ force_severity: true });
    const sev = (i: number) =>
      (JSON.parse(events()[i]?.payload ?? '') as { incident: { severity: string } }).incident.severity;
    expect(capped.body.severity).toBe('SEV3');
    expect(sev(0)).toBe('SEV3');
    expect(forced.body.severity).toBe('SEV1');
    expect(sev(1)).toBe('SEV1');
  });

  it('rolls back the change when recording fails', async () => {
    const { body } = await create();
    db.exec('DROP TABLE webhook_deliveries; DROP TABLE webhook_events;');
    const ack = await send('POST', `/incidents/${body.id}/acknowledge`);
    expect(ack.status).toBe(500);
    expect(stored(body.id).status).toBe('triggered');
    const before = count('incidents');
    const res = await send('POST', '/incidents', { service_id: svc, title: 'x', severity: 'SEV2' });
    expect(res.status).toBe(500);
    expect(count('incidents')).toBe(before);
  });
});
