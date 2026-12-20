import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { addEscalation, countEscalations, listEscalations } from '../src/escalations.js';

let db: Db;
let incidentId: number;
let otherId: number;

const input = (n: string) => ({ from_name: `from-${n}`, to_name: `to-${n}`, to_email: `${n}@example.com` });
const at = new Date('2026-01-01T00:00:00Z');

beforeEach(() => {
  db = openDb(':memory:');
  const service = db.prepare("INSERT INTO services (name, owner_team) VALUES ('checkout', 'payments')").run();
  const make = () =>
    Number(
      db
        .prepare("INSERT INTO incidents (service_id, title, severity, created_at) VALUES (?, 'x', 'SEV2', ?)")
        .run(Number(service.lastInsertRowid), at.toISOString()).lastInsertRowid,
    );
  incidentId = make();
  otherId = make();
});

describe('addEscalation', () => {
  it('stores the from/to names and email and returns the row', () => {
    const row = addEscalation(db, incidentId, input('a'), at);
    expect(row).toEqual({
      id: expect.any(Number),
      incident_id: incidentId,
      from_name: 'from-a',
      to_name: 'to-a',
      to_email: 'a@example.com',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    expect(
      db.prepare('SELECT * FROM incident_escalations WHERE id = ?').get(row.id),
    ).toEqual(row);
  });
});

describe('listEscalations', () => {
  it('returns newest first for desc, ordered by id even when created_at ties', () => {
    for (const n of ['a', 'b', 'c']) addEscalation(db, incidentId, input(n), at);
    addEscalation(db, otherId, input('z'), at);
    expect(listEscalations(db, incidentId, 'desc').map((e) => e.to_name)).toEqual(['to-c', 'to-b', 'to-a']);
  });

  it('defaults to oldest first and is empty for an incident with none', () => {
    for (const n of ['a', 'b']) addEscalation(db, incidentId, input(n), at);
    expect(listEscalations(db, incidentId).map((e) => e.to_name)).toEqual(['to-a', 'to-b']);
    expect(listEscalations(db, otherId)).toEqual([]);
  });
});

describe('countEscalations', () => {
  it('counts only the given incident rows', () => {
    expect(countEscalations(db, incidentId)).toBe(0);
    for (const n of ['a', 'b', 'c']) addEscalation(db, incidentId, input(n), at);
    addEscalation(db, otherId, input('d'), at);
    expect(countEscalations(db, incidentId)).toBe(3);
    expect(countEscalations(db, otherId)).toBe(1);
  });
});
