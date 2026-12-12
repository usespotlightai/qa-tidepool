import type { Db } from './db.js';
import type { ServiceRotation } from './domain/service-oncall.js';

type HeaderRow = { handover_weekday: number; start_date: string };

export function loadServiceRotation(db: Db, serviceId: number): ServiceRotation | undefined {
  const header = db
    .prepare('SELECT handover_weekday, start_date FROM service_rotations WHERE service_id = ?')
    .get(serviceId) as HeaderRow | undefined;
  if (!header) return undefined;
  const rows = db
    .prepare('SELECT name, email, phone FROM service_rotation_people WHERE service_id = ? ORDER BY position')
    .all(serviceId) as { name: string; email: string; phone: string | null }[];
  // A missing number is left out, so rotations without phones keep their existing shape.
  const people = rows.map(({ phone, ...rest }) => (phone === null ? rest : { ...rest, phone }));
  return { people, handover_weekday: header.handover_weekday, start_date: header.start_date };
}

export function saveServiceRotation(db: Db, serviceId: number, rotation: ServiceRotation): void {
  db.transaction(() => {
    db.prepare('DELETE FROM service_rotation_people WHERE service_id = ?').run(serviceId);
    db.prepare(
      `INSERT INTO service_rotations (service_id, handover_weekday, start_date) VALUES (?, ?, ?)
       ON CONFLICT(service_id) DO UPDATE SET handover_weekday = excluded.handover_weekday, start_date = excluded.start_date`,
    ).run(serviceId, rotation.handover_weekday, rotation.start_date);
    const insert = db.prepare(
      'INSERT INTO service_rotation_people (service_id, position, name, email, phone) VALUES (?, ?, ?, ?, ?)',
    );
    rotation.people.forEach((p, i) => insert.run(serviceId, i, p.name, p.email, p.phone ?? null));
  })();
}

export function deleteServiceRotation(db: Db, serviceId: number): boolean {
  return db.transaction(() => {
    db.prepare('DELETE FROM service_rotation_people WHERE service_id = ?').run(serviceId);
    return db.prepare('DELETE FROM service_rotations WHERE service_id = ?').run(serviceId).changes > 0;
  })();
}
