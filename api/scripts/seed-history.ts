// Seeds N services and M incidents over the last 90 days, deterministically from --seed.
// Run: npx tsx scripts/seed-history.ts --services 50 --incidents 50000 --seed 1 --db tidepool.db
import { fileURLToPath } from 'node:url';
import { openDb, type Db } from '../src/db.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SEVERITIES = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

export type SeedOptions = { services: number; incidents: number; seed: number; now: Date; days?: number };

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Everything derives from `seed` and `now`, never from the wall clock. */
export function seedHistory(db: Db, opts: SeedOptions): void {
  const { services, incidents, seed, now } = opts;
  const days = opts.days ?? 90;
  const rand = mulberry32(seed);
  const int = (n: number): number => Math.floor(rand() * n);
  const stamp = now.toISOString();
  const spanMs = days * DAY_MS;
  db.transaction(() => {
    const addService = db.prepare('INSERT INTO services (name, owner_team) VALUES (?, ?)');
    for (let i = 0; i < services; i++) addService.run(`service-${i}`, `team-${i % 10}`);
    const addIncident = db.prepare(
      `INSERT INTO incidents (service_id, title, severity, status, created_at, acknowledged_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < incidents; i++) {
      const created = now.getTime() - int(spanMs);
      const unresolved = rand() < 0.02;
      // Durations from minutes to a few days, so some incidents span several days and overlap.
      const dur = rand() < 0.05 ? (1 + int(72)) * HOUR_MS : (1 + int(240)) * 60_000;
      const resolvedMs = Math.min(created + dur, now.getTime());
      addIncident.run(
        1 + int(services),
        `incident ${i}`,
        SEVERITIES[int(4)],
        unresolved ? 'triggered' : 'resolved',
        new Date(created).toISOString(),
        null,
        unresolved ? null : new Date(resolvedMs).toISOString(),
      );
    }
    const addWindow = db.prepare(
      `INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, canceled_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const perService = new Map<number, number>();
    for (let i = 0; i < Math.min(services * 3, 200); i++) {
      const svc = 1 + (i % services);
      // One window per slot of 10 days per service keeps windows from overlapping.
      const slot = perService.get(svc) ?? 0;
      perService.set(svc, slot + 1);
      const start = now.getTime() - spanMs + slot * 10 * DAY_MS + int(5 * DAY_MS);
      if (start >= now.getTime()) continue;
      const end = start + (1 + int(12)) * HOUR_MS;
      const canceled = i % 7 === 0 ? new Date(start - HOUR_MS).toISOString() : null;
      addWindow.run(svc, `maintenance ${i}`, new Date(start).toISOString(), new Date(end).toISOString(), canceled, stamp, stamp);
    }
  })();
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? (process.argv[i + 1] as string) : fallback;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb(arg('db', 'tidepool-history.db'));
  const opts = {
    services: Number(arg('services', '50')),
    incidents: Number(arg('incidents', '50000')),
    seed: Number(arg('seed', '1')),
    now: new Date(arg('now', new Date().toISOString())),
  };
  seedHistory(db, opts);
  console.log(JSON.stringify({ event: 'seed.history', ...opts, now: opts.now.toISOString() }));
}
