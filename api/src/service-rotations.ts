import type { Db } from './db.js';
import type { ServiceRotation } from './domain/service-oncall.js';

type HeaderRow = { handover_weekday: number; start_date: string };

export function loadServiceRotation(db: Db, serviceId: number): ServiceRotation | undefined {
  const header = db
    .prepare('SELECT handover_weekday, start_date FROM service_rotations WHERE service_id = ?')
    .get(serviceId) as HeaderRow | undefined;
  if (!header) return undefined;
  const people = db
    .prepare('SELECT name, email FROM service_rotation_people WHERE service_id = ? ORDER BY position')
    .all(serviceId) as { name: string; email: string }[];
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
      'INSERT INTO service_rotation_people (service_id, position, name, email) VALUES (?, ?, ?, ?)',
    );
    rotation.people.forEach((p, i) => insert.run(serviceId, i, p.name, p.email));
  })();
}
