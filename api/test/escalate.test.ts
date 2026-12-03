import { describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { runEscalations } from '../src/escalate.js';
import { listEscalations } from '../src/escalations.js';
import { saveServiceRotation } from '../src/service-rotations.js';
import { listTimeline } from '../src/timeline.js';

const T0 = '2026-01-07T12:00:00.000Z';
const at = (min: number): Date => new Date(Date.parse(T0) + min * 60_000);
const names = ['Ann', 'Bob', 'Cy'];

function seed(opts: { people?: string[]; responder?: string | null } = {}): { db: Db; id: number } {
  const db = openDb(':memory:');
  const s = db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout', 'pay')").run();
  const sid = Number(s.lastInsertRowid);
  const people = opts.people ?? names;
  if (people.length > 0) {
    saveServiceRotation(db, sid, {
      people: people.map((n) => ({ name: n, email: `${n.toLowerCase()}@x.io` })),
      handover_weekday: 1,
      start_date: '2026-01-05',
    });
  }
  const i = db
    .prepare(
      "INSERT INTO incidents (service_id, title, severity, status, created_at, responder) VALUES (?, 'down', 'SEV2', 'triggered', ?, ?)",
    )
    .run(sid, T0, opts.responder === undefined ? 'Ann' : opts.responder);
  return { db, id: Number(i.lastInsertRowid) };
}
const responder = (db: Db, id: number): string | null =>
  (db.prepare('SELECT responder FROM incidents WHERE id = ?').get(id) as { responder: string | null })
    .responder;

describe('runEscalations', () => {
  it('escalates at the timeout, writing responder, escalation row and timeline entry', () => {
    const { db, id } = seed();
    expect(runEscalations(db, at(14))).toBe(0);
    expect(runEscalations(db, at(15))).toBe(1);
    expect(responder(db, id)).toBe('Bob');
    const rows = listEscalations(db, id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from_name: 'Ann', to_name: 'Bob', to_email: 'bob@x.io', created_at: at(15).toISOString() });
    const tl = listTimeline(db, id);
    expect(tl).toHaveLength(1);
    expect(tl[0]).toMatchObject({
      kind: 'escalation',
      body: 'Escalated from Ann to Bob after 15 minutes without acknowledgement',
      author: null,
      created_at: at(15).toISOString(),
    });
  });

  it('uses the singular for a 1-minute timeout', () => {
    const { db, id } = seed();
    db.prepare('UPDATE services SET escalation_timeout_minutes = 1').run();
    expect(runEscalations(db, at(1))).toBe(1);
    expect(listTimeline(db, id)[0]?.body).toBe(
      'Escalated from Ann to Bob after 1 minute without acknowledgement',
    );
  });

  it('is idempotent at the same now and waits a full timeout for the next level', () => {
    const { db, id } = seed();
    expect(runEscalations(db, at(15))).toBe(1);
    expect(runEscalations(db, at(15))).toBe(0);
    expect(runEscalations(db, at(16))).toBe(0);
    expect(runEscalations(db, at(29))).toBe(0);
    expect(runEscalations(db, at(30))).toBe(1);
    expect(responder(db, id)).toBe('Cy');
  });

  it('catches up one level per call after a long outage', () => {
    const { db, id } = seed();
    expect(runEscalations(db, at(150))).toBe(1);
    expect(responder(db, id)).toBe('Bob');
    expect(listEscalations(db, id)).toHaveLength(1);
  });

  it('stops after the last person', () => {
    const { db, id } = seed();
    runEscalations(db, at(15));
    runEscalations(db, at(30));
    expect(runEscalations(db, at(500))).toBe(0);
    expect(responder(db, id)).toBe('Cy');
    expect(listEscalations(db, id)).toHaveLength(2);
    expect(listTimeline(db, id)).toHaveLength(2);
  });

  it('lets an acknowledge between ticks win', () => {
    const { db, id } = seed();
    db.prepare("UPDATE incidents SET status = 'acknowledged' WHERE id = ?").run(id);
    expect(runEscalations(db, at(100))).toBe(0);
    expect(listEscalations(db, id)).toHaveLength(0);
    expect(responder(db, id)).toBe('Ann');
  });

  it('leaves manual responders, null responders, single-person and rotation-less services alone', () => {
    const manual = seed({ responder: 'Zed' });
    expect(runEscalations(manual.db, at(100))).toBe(0);
    expect(responder(manual.db, manual.id)).toBe('Zed');
    expect(runEscalations(seed({ responder: null }).db, at(100))).toBe(0);
    expect(runEscalations(seed({ people: ['Ann'] }).db, at(100))).toBe(0);
    expect(runEscalations(seed({ people: [] }).db, at(100))).toBe(0);
  });
});

describe('incident.escalated events', () => {
  const events = (db: Db): { type: string; service_id: number; payload: string; created_at: string }[] =>
    db.prepare('SELECT * FROM webhook_events ORDER BY id').all() as never;
  const sub = (db: Db, types: string[], serviceId: number | null = null, paused = 0): void => {
    db.prepare(
      `INSERT INTO webhook_subscriptions (url, secret, event_types, service_id, paused, created_at, updated_at)
       VALUES ('https://example.com/h', 'secretsecretsecret', ?, ?, ?, ?, ?)`,
    ).run(JSON.stringify(types), serviceId, paused, T0, T0);
  };
  const deliveries = (db: Db): number =>
    (db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'pending'").get() as { n: number }).n;

  it('records one event with the updated incident and escalation, and none on repeat', () => {
    const { db, id } = seed();
    runEscalations(db, at(15));
    runEscalations(db, at(15));
    const ev = events(db);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: 'incident.escalated', created_at: at(15).toISOString() });
    const payload = JSON.parse(ev[0]?.payload ?? '{}') as {
      incident: Record<string, unknown>;
      escalation: unknown;
    };
    expect(ev[0]?.service_id).toBe(payload.incident.service_id);
    expect(payload.incident).toMatchObject({
      id,
      title: 'down',
      status: 'triggered',
      responder: 'Bob',
      acknowledged_at: null,
      resolved_at: null,
    });
    expect(payload.escalation).toEqual({ from_name: 'Ann', to_name: 'Bob' });
  });

  it('records a second event for the next level', () => {
    const { db } = seed();
    runEscalations(db, at(15));
    runEscalations(db, at(30));
    const ev = events(db);
    expect(ev).toHaveLength(2);
    expect(JSON.parse(ev[1]?.payload ?? '{}')).toMatchObject({ escalation: { from_name: 'Bob', to_name: 'Cy' } });
  });

  it('records nothing for an acknowledged incident or one without a rotation', () => {
    const a = seed();
    a.db.prepare("UPDATE incidents SET status = 'acknowledged'").run();
    runEscalations(a.db, at(15));
    expect(events(a.db)).toHaveLength(0);
    const b = seed({ people: [] });
    runEscalations(b.db, at(15));
    expect(events(b.db)).toHaveLength(0);
  });

  it('creates pending deliveries only for matching subscribers', () => {
    const { db } = seed();
    sub(db, ['incident.escalated']);
    sub(db, ['incident.escalated'], 1);
    sub(db, ['incident.created']);
    sub(db, ['incident.escalated'], null, 1);
    db.prepare("INSERT INTO services (name, owner_team) VALUES ('other', 'pay')").run();
    sub(db, ['incident.escalated'], 2);
    runEscalations(db, at(15));
    expect(deliveries(db)).toBe(2);
  });
});
